package main

import (
	"bufio"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"ast120/sim"
)

const testOrigin = "http://127.0.0.1:5173"

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(NewHub([]string{testOrigin}))
	t.Cleanup(srv.Close)
	return srv
}

// client is a bare RFC 6455 client: masked frames out, unmasked frames in.
type client struct {
	t  *testing.T
	nc net.Conn
	br *bufio.Reader
}

func dial(t *testing.T, srv *httptest.Server, origin string) (*client, int) {
	t.Helper()
	nc, err := net.Dial("tcp", strings.TrimPrefix(srv.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	key := make([]byte, 16)
	_, _ = rand.Read(key)
	req := "GET /ws HTTP/1.1\r\nHost: test\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
		"Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: " + base64.StdEncoding.EncodeToString(key) + "\r\n"
	if origin != "" {
		req += "Origin: " + origin + "\r\n"
	}
	req += "\r\n"
	if _, err := nc.Write([]byte(req)); err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(nc)
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		t.Fatal(err)
	}
	c := &client{t: t, nc: nc, br: br}
	t.Cleanup(func() { nc.Close() })
	return c, resp.StatusCode
}

func (c *client) frame(op byte, p []byte, masked bool) {
	b := []byte{0x80 | op}
	mbit := byte(0)
	if masked {
		mbit = 0x80
	}
	switch {
	case len(p) < 126:
		b = append(b, mbit|byte(len(p)))
	case len(p) <= 0xFFFF:
		b = append(b, mbit|126, byte(len(p)>>8), byte(len(p)))
	default:
		b = append(b, mbit|127)
		b = binary.BigEndian.AppendUint64(b, uint64(len(p)))
	}
	q := append([]byte(nil), p...)
	if masked {
		mask := []byte{1, 2, 3, 4}
		b = append(b, mask...)
		for i := range q {
			q[i] ^= mask[i&3]
		}
	}
	_, _ = c.nc.Write(append(b, q...))
}

func (c *client) send(p []byte) { c.frame(opBinary, p, true) }

// next returns the next data message, or opClose / 0xFF when the socket ends.
func (c *client) next() (byte, []byte) {
	_ = c.nc.SetReadDeadline(time.Now().Add(3 * time.Second))
	for {
		var h [2]byte
		if _, err := io.ReadFull(c.br, h[:]); err != nil {
			return 0xFF, nil
		}
		op := h[0] & 0x0F
		n := uint64(h[1] & 0x7F)
		if n == 126 {
			var b [2]byte
			_, _ = io.ReadFull(c.br, b[:])
			n = uint64(binary.BigEndian.Uint16(b[:]))
		} else if n == 127 {
			var b [8]byte
			_, _ = io.ReadFull(c.br, b[:])
			n = binary.BigEndian.Uint64(b[:])
		}
		p := make([]byte, n)
		if _, err := io.ReadFull(c.br, p); err != nil {
			return 0xFF, nil
		}
		if op == opPing {
			c.frame(opPong, p, true)
			continue
		}
		return op, p
	}
}

// await reads until a message of the given kind arrives.
func (c *client) await(kind byte) []byte {
	c.t.Helper()
	for i := 0; i < 400; i++ {
		op, p := c.next()
		if op != opBinary {
			c.t.Fatalf("waiting for 0x%02x: got op 0x%x %v", kind, op, p)
		}
		if len(p) > 0 && p[0] == kind {
			return p
		}
	}
	c.t.Fatalf("no 0x%02x message", kind)
	return nil
}

func helloMsg(name, room string, preset byte) []byte {
	b := []byte{msgHello, preset, byte(len(name))}
	b = append(b, name...)
	b = append(b, byte(len(room)))
	return append(b, room...)
}

func expectClosed(t *testing.T, c *client, what string) {
	t.Helper()
	for i := 0; i < 80; i++ {
		op, _ := c.next()
		if op == opClose || op == 0xFF {
			return
		}
	}
	t.Errorf("%s: connection stayed open", what)
}

func telemetryOf(t *testing.T, p []byte) []float64 {
	t.Helper()
	if len(p) != 1+8*sim.TelemetryLen {
		t.Fatalf("telemetry is %d bytes", len(p))
	}
	out := make([]float64, sim.TelemetryLen)
	for i := range out {
		out[i] = math.Float64frombits(binary.LittleEndian.Uint64(p[1+8*i:]))
	}
	return out
}

func TestRejectsForeignOrigin(t *testing.T) {
	srv := newTestServer(t)
	if _, code := dial(t, srv, "https://evil.example"); code != http.StatusForbidden {
		t.Fatalf("foreign origin got %d, want 403", code)
	}
	if _, code := dial(t, srv, ""); code != http.StatusForbidden {
		t.Fatalf("missing origin got %d, want 403", code)
	}
}

func TestJoinAndTelemetry(t *testing.T) {
	srv := newTestServer(t)
	c, code := dial(t, srv, testOrigin)
	if code != http.StatusSwitchingProtocols {
		t.Fatalf("upgrade got %d", code)
	}
	c.send(helloMsg("Ada", "lab", 0))
	w := c.await(msgWelcome)
	if w[1] != 0 || w[2] != MaxPlayers || string(w[4:]) != "lab" {
		t.Fatalf("bad welcome %v", w)
	}
	tel := telemetryOf(t, c.await(msgTelemetry))
	if tel[0] != sim.LayoutVersion || tel[6] != float64(sim.Prelaunch) {
		t.Fatalf("telemetry version %v phase %v", tel[0], tel[6])
	}
	c.send([]byte{msgCommand, cmdLaunch, 0})
	for i := 0; i < 40; i++ {
		tel = telemetryOf(t, c.await(msgTelemetry))
		if tel[6] == float64(sim.Countdown) {
			return
		}
	}
	t.Fatal("launch command did not start the countdown")
}

func TestTwoPilotsShareARoom(t *testing.T) {
	srv := newTestServer(t)
	a, _ := dial(t, srv, testOrigin)
	b, _ := dial(t, srv, testOrigin)
	a.send(helloMsg("Ada", "crew", 0))
	a.await(msgWelcome)
	b.send(helloMsg("Grace", "crew", 1))
	wb := b.await(msgWelcome)
	if wb[1] != 1 {
		t.Fatalf("second pilot got slot %d", wb[1])
	}

	// Each sees the other in traffic.
	var tr []byte
	for i := 0; i < 40; i++ {
		tr = a.await(msgTraffic)
		if tr[9] == 1 {
			break
		}
	}
	if tr[9] != 1 || tr[10] != 1 || tr[11] != 1 {
		t.Fatalf("a should see one vessel in slot 1 with preset 1: %v", tr[:16])
	}
	ta := telemetryOf(t, a.await(msgTelemetry))
	tb := telemetryOf(t, b.await(msgTelemetry))
	if ta[50] == tb[50] {
		t.Fatalf("pads should differ, both at %v", ta[50])
	}

	// Warp vote: the session runs at the lower request.
	a.send([]byte{msgCommand, cmdWarp, 8})
	b.send([]byte{msgCommand, cmdWarp, 3})
	for i := 0; i < 80; i++ {
		r := a.await(msgRoster)
		if r[1] == 3 && r[3] == 2 {
			for k := 0; k < 10; k++ {
				tb = telemetryOf(t, b.await(msgTelemetry))
				if tb[4] == sim.WarpLevels[3] {
					return
				}
			}
			t.Fatalf("b runs at %vx, want %vx", tb[4], sim.WarpLevels[3])
		}
	}
	t.Fatal("roster never showed the session at warp level 3")
}

func TestRosterHasNoAddresses(t *testing.T) {
	srv := newTestServer(t)
	a, _ := dial(t, srv, testOrigin)
	a.send(helloMsg("Ada", "priv", 0))
	r := a.await(msgRoster)
	if strings.Contains(string(r), "127.0.0.1") {
		t.Fatal("roster leaks an address")
	}
	if want := 4 + 9 + len("Ada"); len(r) != want {
		t.Fatalf("roster is %d bytes, want exactly %d (slot, vessel, seat, flags, preset, warp, phase, vote, name)", len(r), want)
	}
}

func TestBadHelloIsRefused(t *testing.T) {
	srv := newTestServer(t)
	for _, tc := range []struct {
		name string
		msg  []byte
	}{
		{"script name", helloMsg("<script>", "lab", 0)},
		{"too long", helloMsg(strings.Repeat("a", 21), "lab", 0)},
		{"one char", helloMsg("a", "lab", 0)},
		{"upper room", helloMsg("Ada", "LAB", 0)},
		{"bad preset", helloMsg("Ada", "lab", 99)},
		{"trailing junk", append(helloMsg("Ada", "lab", 0), 0)},
		{"input first", []byte{msgInput, 0, 0, 0}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, _ := dial(t, srv, testOrigin)
			c.send(tc.msg)
			op, p := c.next()
			if op == opBinary && (len(p) < 2 || p[0] != msgError) {
				t.Fatalf("expected an error, got %v", p)
			}
			expectClosed(t, c, tc.name)
		})
	}
}

func TestProtocolViolationsClose(t *testing.T) {
	srv := newTestServer(t)
	join := func(room string) *client {
		c, _ := dial(t, srv, testOrigin)
		c.send(helloMsg("Ada", room, 0))
		c.await(msgWelcome)
		return c
	}
	c := join("a")
	c.frame(opBinary, []byte{msgInput, 0, 0, 0}, false)
	expectClosed(t, c, "unmasked frame")

	c = join("b")
	c.send(make([]byte, maxClientMessage+1))
	expectClosed(t, c, "oversized message")

	c = join("c")
	c.frame(opText, []byte("hi"), true)
	expectClosed(t, c, "text frame")

	c = join("d")
	c.send([]byte{msgCommand, 99, 0})
	expectClosed(t, c, "unknown command")
}

func TestFloodIsRateLimited(t *testing.T) {
	srv := newTestServer(t)
	c, _ := dial(t, srv, testOrigin)
	c.send(helloMsg("Ada", "flood", 0))
	c.await(msgWelcome)
	for i := 0; i < MsgBurst*3; i++ {
		c.send([]byte{msgInput, 0, 0, 0})
	}
	for i := 0; i < 400; i++ {
		op, p := c.next()
		if op == opBinary && len(p) == 2 && p[0] == msgError && p[1] == errRateLimited {
			expectClosed(t, c, "flood")
			return
		}
		if op == opClose || op == 0xFF {
			return
		}
	}
	t.Fatal("flood was not cut off")
}

func TestPerAddressConnectionCap(t *testing.T) {
	srv := newTestServer(t)
	codes := map[int]int{}
	for i := 0; i < MaxConnsPerIP+2; i++ {
		_, code := dial(t, srv, testOrigin)
		codes[code]++
	}
	if codes[http.StatusSwitchingProtocols] != MaxConnsPerIP {
		t.Fatalf("expected %d upgrades, got %v", MaxConnsPerIP, codes)
	}
}

func TestRoomCap(t *testing.T) {
	h := NewHub([]string{testOrigin})
	var first *Room
	for i := 0; i < MaxPlayers; i++ {
		r, p, _ := h.join("full", "Pilot", 0)
		if p == nil {
			t.Fatalf("slot %d refused", i)
		}
		first = r
	}
	defer close(first.quit)
	if _, p, code := h.join("full", "Extra", 0); p != nil || code != errRoomFull {
		t.Fatalf("room accepted more than MaxPlayers (code %d)", code)
	}
}

func TestServerRoomCap(t *testing.T) {
	h := NewHub([]string{testOrigin})
	for i := 0; i < MaxRooms; i++ {
		r, p, _ := h.join(fmt.Sprintf("room-%d", i), "Pilot", 0)
		if p == nil {
			t.Fatalf("room %d refused", i)
		}
		defer close(r.quit)
	}
	if _, p, code := h.join("one-more", "Pilot", 0); p != nil || code != errServerFull {
		t.Fatalf("hub opened more than MaxRooms (code %d)", code)
	}
}

// After the last pilot leaves, the room is closed and a new join gets a fresh one.
func TestRejoinAfterRoomCloses(t *testing.T) {
	h := NewHub([]string{testOrigin})
	r1, p1, _ := h.join("solo", "Pilot", 0)
	h.leave(r1, p1)
	select {
	case <-r1.quit:
	default:
		t.Fatal("empty room was not closed")
	}
	r2, p2, _ := h.join("solo", "Pilot", 0)
	if p2 == nil || r2 == r1 {
		t.Fatal("join after close reused the dead room")
	}
	h.leave(r2, p2)
}

func TestParseOrigins(t *testing.T) {
	if _, err := parseOrigins(""); err == nil {
		t.Error("empty list accepted")
	}
	for _, bad := range []string{"localhost:5173", "http://a.b/path", "ftp://a", "http://u:p@a"} {
		if _, err := parseOrigins(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	got, err := parseOrigins(" http://127.0.0.1:5173 , https://orbital.example ")
	if err != nil || len(got) != 2 {
		t.Errorf("good list rejected: %v %v", got, err)
	}
}

func TestClientIPBehindProxy(t *testing.T) {
	h := NewHub([]string{testOrigin})
	req := httptest.NewRequest("GET", "/ws", nil)
	req.RemoteAddr = "10.0.0.9:5555"
	req.Header.Add("X-Forwarded-For", "1.2.3.4, 203.0.113.7")

	if got := h.clientIP(req); got != "10.0.0.9" {
		t.Errorf("without TrustProxy: %s, want the socket address", got)
	}
	h.TrustProxy = true
	if got := h.clientIP(req); got != "203.0.113.7" {
		t.Errorf("with TrustProxy: %s, want the entry the proxy appended", got)
	}
	req.Header.Set("X-Forwarded-For", "not an address")
	if got := h.clientIP(req); got != "10.0.0.9" {
		t.Errorf("bad header: %s, want the socket address", got)
	}
}

func TestParseFlagEnv(t *testing.T) {
	for v, want := range map[string]bool{"": false, "0": false, "1": true} {
		t.Setenv("ORBITAL_TEST_FLAG", v)
		if got, err := parseFlagEnv("ORBITAL_TEST_FLAG"); err != nil || got != want {
			t.Errorf("%q: %v %v, want %v", v, got, err, want)
		}
	}
	t.Setenv("ORBITAL_TEST_FLAG", "yes")
	if _, err := parseFlagEnv("ORBITAL_TEST_FLAG"); err == nil {
		t.Error("expected an error for a value other than 0 or 1")
	}
}
