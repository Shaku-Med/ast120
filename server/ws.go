package main

import (
	"bufio"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// A small RFC 6455 server side, enough for this game: binary messages only, no
// fragmentation, no extensions. Written here instead of pulling in a module.

const (
	wsGUID          = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
	opContinuation  = 0x0
	opText          = 0x1
	opBinary        = 0x2
	opClose         = 0x8
	opPing          = 0x9
	opPong          = 0xA
	closeNormal     = 1000
	closeProtocol   = 1002
	closeUnsupport  = 1003
	closePolicy     = 1008
	closeTooBig     = 1009
	writeTimeout    = 5 * time.Second
	maxControlBytes = 125
)

var (
	errBadHandshake = errors.New("websocket: bad handshake")
	errClosed       = errors.New("websocket: closed")
)

type closeError struct {
	code int
	msg  string
}

func (e *closeError) Error() string { return "websocket: " + e.msg }

// Conn is one upgraded connection. Reads happen on one goroutine; writes are
// serialised by a mutex.
type Conn struct {
	nc       net.Conn
	br       *bufio.Reader
	wmu      sync.Mutex
	maxRead  int
	idle     time.Duration
	closed   bool
	closeMu  sync.Mutex
	scratch  []byte
	writeBuf []byte
}

func headerHas(h http.Header, name, token string) bool {
	for _, v := range h.Values(name) {
		for _, part := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(part), token) {
				return true
			}
		}
	}
	return false
}

// Upgrade validates the handshake and takes over the connection. The caller
// must already have checked the Origin.
func Upgrade(w http.ResponseWriter, r *http.Request, maxRead int, idle time.Duration) (*Conn, error) {
	key := r.Header.Get("Sec-WebSocket-Key")
	if r.Method != http.MethodGet ||
		!headerHas(r.Header, "Connection", "upgrade") ||
		!headerHas(r.Header, "Upgrade", "websocket") ||
		r.Header.Get("Sec-WebSocket-Version") != "13" {
		http.Error(w, "websocket upgrade required", http.StatusBadRequest)
		return nil, errBadHandshake
	}
	if raw, err := base64.StdEncoding.DecodeString(key); err != nil || len(raw) != 16 {
		http.Error(w, "bad websocket key", http.StatusBadRequest)
		return nil, errBadHandshake
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "upgrade unsupported", http.StatusInternalServerError)
		return nil, errBadHandshake
	}
	nc, rw, err := hj.Hijack()
	if err != nil {
		return nil, err
	}
	sum := sha1.Sum([]byte(key + wsGUID))
	resp := "HTTP/1.1 101 Switching Protocols\r\n" +
		"Upgrade: websocket\r\nConnection: Upgrade\r\n" +
		"Sec-WebSocket-Accept: " + base64.StdEncoding.EncodeToString(sum[:]) + "\r\n\r\n"
	_ = nc.SetWriteDeadline(time.Now().Add(writeTimeout))
	if _, err := nc.Write([]byte(resp)); err != nil {
		nc.Close()
		return nil, err
	}
	return &Conn{nc: nc, br: rw.Reader, maxRead: maxRead, idle: idle}, nil
}

// ReadMessage returns the next binary message. Pings are answered, pongs are
// ignored, and anything this protocol does not use closes the connection.
func (c *Conn) ReadMessage() ([]byte, error) {
	for {
		_ = c.nc.SetReadDeadline(time.Now().Add(c.idle))
		var h [2]byte
		if _, err := io.ReadFull(c.br, h[:]); err != nil {
			return nil, err
		}
		fin := h[0]&0x80 != 0
		rsv := h[0] & 0x70
		op := h[0] & 0x0F
		masked := h[1]&0x80 != 0
		n := uint64(h[1] & 0x7F)
		if rsv != 0 {
			return nil, c.fail(closeProtocol, "reserved bits set")
		}
		if !masked {
			return nil, c.fail(closeProtocol, "client frames must be masked")
		}
		switch n {
		case 126:
			var b [2]byte
			if _, err := io.ReadFull(c.br, b[:]); err != nil {
				return nil, err
			}
			n = uint64(binary.BigEndian.Uint16(b[:]))
		case 127:
			var b [8]byte
			if _, err := io.ReadFull(c.br, b[:]); err != nil {
				return nil, err
			}
			n = binary.BigEndian.Uint64(b[:])
		}
		control := op >= opClose
		if control && (!fin || n > maxControlBytes) {
			return nil, c.fail(closeProtocol, "bad control frame")
		}
		if !control && n > uint64(c.maxRead) {
			return nil, c.fail(closeTooBig, "message too big")
		}
		var mask [4]byte
		if _, err := io.ReadFull(c.br, mask[:]); err != nil {
			return nil, err
		}
		if cap(c.scratch) < int(n) {
			c.scratch = make([]byte, n)
		}
		p := c.scratch[:n]
		if _, err := io.ReadFull(c.br, p); err != nil {
			return nil, err
		}
		for i := range p {
			p[i] ^= mask[i&3]
		}

		switch op {
		case opBinary:
			if !fin {
				return nil, c.fail(closeUnsupport, "fragmented messages are not supported")
			}
			out := make([]byte, len(p))
			copy(out, p)
			return out, nil
		case opPing:
			if err := c.writeFrame(opPong, p); err != nil {
				return nil, err
			}
		case opPong:
		case opClose:
			code := closeNormal
			if len(p) >= 2 {
				code = int(binary.BigEndian.Uint16(p))
			}
			c.Close(closeNormal, "")
			return nil, &closeError{code, "peer closed"}
		case opText, opContinuation:
			return nil, c.fail(closeUnsupport, "binary messages only")
		default:
			return nil, c.fail(closeProtocol, "unknown opcode")
		}
	}
}

func (c *Conn) fail(code int, msg string) error {
	c.Close(code, msg)
	return &closeError{code, msg}
}

// WriteBinary sends one unfragmented binary message.
func (c *Conn) WriteBinary(p []byte) error { return c.writeFrame(opBinary, p) }

// Ping sends a keepalive; browsers answer with a pong automatically.
func (c *Conn) Ping() error { return c.writeFrame(opPing, nil) }

func (c *Conn) writeFrame(op byte, p []byte) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	if c.isClosed() && op != opClose {
		return errClosed
	}
	b := c.writeBuf[:0]
	b = append(b, 0x80|op)
	switch n := len(p); {
	case n < 126:
		b = append(b, byte(n))
	case n <= 0xFFFF:
		b = append(b, 126, byte(n>>8), byte(n))
	default:
		b = append(b, 127)
		b = binary.BigEndian.AppendUint64(b, uint64(n))
	}
	b = append(b, p...)
	c.writeBuf = b
	_ = c.nc.SetWriteDeadline(time.Now().Add(writeTimeout))
	_, err := c.nc.Write(b)
	return err
}

func (c *Conn) isClosed() bool {
	c.closeMu.Lock()
	defer c.closeMu.Unlock()
	return c.closed
}

// Close sends a close frame once and shuts the socket.
func (c *Conn) Close(code int, reason string) {
	c.closeMu.Lock()
	if c.closed {
		c.closeMu.Unlock()
		return
	}
	c.closed = true
	c.closeMu.Unlock()
	if len(reason) > maxControlBytes-2 {
		reason = reason[:maxControlBytes-2]
	}
	payload := binary.BigEndian.AppendUint16(nil, uint16(code))
	payload = append(payload, reason...)
	_ = c.writeFrame(opClose, payload)
	_ = c.nc.Close()
}
