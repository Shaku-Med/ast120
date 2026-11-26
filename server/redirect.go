package main

import (
	"bufio"
	"errors"
	"io"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

// httpsOnly lets plain HTTP and HTTPS share one port. Someone who types the
// address without https:// gets a redirect to the https origin instead of a
// handshake error. It only ever redirects to an origin in the allow list, so
// a forged Host header cannot bounce anyone elsewhere.
type httpsOnly struct {
	net.Listener
	origins []string
	tls     chan net.Conn
	done    chan struct{}
	once    sync.Once
}

func newHTTPSOnly(l net.Listener, origins []string) *httpsOnly {
	h := &httpsOnly{Listener: l, origins: origins, tls: make(chan net.Conn), done: make(chan struct{})}
	go h.sort()
	return h
}

// peeked replays the bytes read while deciding what kind of connection it is.
type peeked struct {
	net.Conn
	r *bufio.Reader
}

func (p peeked) Read(b []byte) (int, error) { return p.r.Read(b) }

func (h *httpsOnly) sort() {
	for {
		c, err := h.Listener.Accept()
		if errors.Is(err, net.ErrClosed) {
			h.Close()
			return
		}
		if err != nil { // e.g. out of file handles: wait and keep serving
			time.Sleep(50 * time.Millisecond)
			continue
		}
		go h.route(c)
	}
}

func (h *httpsOnly) route(c net.Conn) {
	c.SetReadDeadline(time.Now().Add(5 * time.Second))
	r := bufio.NewReaderSize(c, 4<<10)
	first, err := r.Peek(1)
	if err != nil {
		c.Close()
		return
	}
	c.SetReadDeadline(time.Time{})
	if first[0] == 0x16 { // TLS handshake record
		select {
		case h.tls <- peeked{c, r}:
		case <-h.done:
			c.Close()
		}
		return
	}
	h.redirect(c, r)
}

func (h *httpsOnly) redirect(c net.Conn, r *bufio.Reader) {
	defer c.Close()
	c.SetDeadline(time.Now().Add(5 * time.Second))
	req, err := http.ReadRequest(bufio.NewReader(io.LimitReader(r, 8<<10)))
	status, target := http.StatusBadRequest, ""
	if err == nil && !strings.ContainsAny(req.Host, "/\\@") && slices.Contains(h.origins, "https://"+req.Host) {
		status, target = http.StatusMovedPermanently, "https://"+req.Host+"/"
	}
	res := &http.Response{StatusCode: status, ProtoMajor: 1, ProtoMinor: 1, Header: http.Header{}, Close: true}
	if target != "" {
		res.Header.Set("Location", target)
	}
	res.Header.Set("Content-Length", "0")
	res.Write(c)
}

func (h *httpsOnly) Accept() (net.Conn, error) {
	select {
	case c := <-h.tls:
		return c, nil
	case <-h.done:
		return nil, net.ErrClosed
	}
}

func (h *httpsOnly) Close() error {
	var err error
	h.once.Do(func() {
		close(h.done)
		err = h.Listener.Close()
	})
	return err
}
