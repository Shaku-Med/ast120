package main

import (
	"errors"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	MaxConnsPerIP   = 12              // a classroom shares one public address: a full room plus reconnects
	ConnBurstPerIP  = 12              // new connections allowed at once
	ConnRefillPerIP = 3 * time.Second // one more every this long
	MsgBurst        = 120
	MsgPerSecond    = 60
	HelloTimeout    = 15 * time.Second // a slow laptop rebuilding the scene on join can stall this long
	IdleTimeout     = 30 * time.Second
	PingEvery       = 15 * time.Second
	maxTrackedIPs   = 16384
)

// bucket is a token bucket. Not safe for concurrent use; callers lock.
type bucket struct {
	tokens float64
	max    float64
	rate   float64 // tokens per second
	last   time.Time
}

func newBucket(max, rate float64, now time.Time) bucket {
	return bucket{tokens: max, max: max, rate: rate, last: now}
}

func (b *bucket) take(now time.Time) bool {
	b.tokens = min(b.max, b.tokens+now.Sub(b.last).Seconds()*b.rate)
	b.last = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

type ipState struct {
	conns  int
	dial   bucket
	seenAt time.Time
}

// Hub owns the rooms and the per address limits.
type Hub struct {
	origins map[string]bool
	mu      sync.Mutex
	rooms   map[string]*Room
	ips     map[string]*ipState
	now     func() time.Time
	// TrustProxy reads the client address from X-Forwarded-For. Only for a
	// server that is reachable solely through a proxy that adds that header.
	TrustProxy bool
}

func NewHub(origins []string) *Hub {
	h := &Hub{origins: map[string]bool{}, rooms: map[string]*Room{}, ips: map[string]*ipState{}, now: time.Now}
	for _, o := range origins {
		h.origins[o] = true
	}
	return h
}

// clientIP is the address the per address limits count against. Behind a
// trusted proxy it is the last X-Forwarded-For entry: proxies append the
// address they saw, so that entry came from the proxy itself, while anything
// to its left came from the client and could be made up.
func (h *Hub) clientIP(r *http.Request) string {
	if h.TrustProxy {
		if v := r.Header.Values("X-Forwarded-For"); len(v) > 0 {
			parts := strings.Split(v[len(v)-1], ",")
			if ip := net.ParseIP(strings.TrimSpace(parts[len(parts)-1])); ip != nil {
				return ip.String()
			}
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// admit applies the per address limits before the upgrade.
func (h *Hub) admit(ip string) (release func(), code int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	s := h.ips[ip]
	if s == nil {
		if len(h.ips) > 4096 {
			h.sweepLocked(now)
		}
		// Fail closed under an address spray rather than growing without bound.
		if len(h.ips) >= maxTrackedIPs {
			return nil, errRateLimited
		}
		s = &ipState{dial: newBucket(ConnBurstPerIP, 1/ConnRefillPerIP.Seconds(), now)}
		h.ips[ip] = s
	}
	s.seenAt = now
	if s.conns >= MaxConnsPerIP {
		return nil, errTooMany
	}
	if !s.dial.take(now) {
		return nil, errRateLimited
	}
	s.conns++
	return func() {
		h.mu.Lock()
		s.conns--
		h.mu.Unlock()
	}, 0
}

func (h *Hub) sweepLocked(now time.Time) {
	for ip, s := range h.ips {
		if s.conns == 0 && now.Sub(s.seenAt) > 10*time.Minute {
			delete(h.ips, ip)
		}
	}
}

// join finds or opens the room and takes a slot in one step under the hub lock,
// so a room that is closing because its last pilot left can never be joined.
func (h *Hub) join(roomName, name string, preset int) (*Room, *Player, int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[roomName]
	if r == nil {
		if len(h.rooms) >= MaxRooms {
			return nil, nil, errServerFull
		}
		r = newRoom(roomName, h)
		h.rooms[roomName] = r
		go r.run()
	}
	p, ok := r.join(name, preset)
	if !ok {
		return nil, nil, errRoomFull
	}
	return r, p, 0
}

func (h *Hub) leave(r *Room, p *Player) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if r.leave(p) && h.rooms[r.name] == r {
		delete(h.rooms, r.name)
		close(r.quit)
	}
}

// ServeHTTP handles /ws: origin check, limits, upgrade, then the session.
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !h.origins[r.Header.Get("Origin")] {
		http.Error(w, "origin not allowed", http.StatusForbidden)
		return
	}
	release, code := h.admit(h.clientIP(r))
	if release == nil {
		status := http.StatusTooManyRequests
		if code == errTooMany {
			status = http.StatusConflict
		}
		http.Error(w, "too many connections", status)
		return
	}
	defer release()
	c, err := Upgrade(w, r, maxClientMessage, IdleTimeout)
	if err != nil {
		return
	}
	h.serve(c)
}

func (h *Hub) serve(c *Conn) {
	defer c.Close(closeNormal, "")
	c.idle = HelloTimeout
	msg, err := c.ReadMessage()
	if err != nil {
		return
	}
	c.idle = IdleTimeout
	hl, err := parseHello(msg, presetCount)
	if err != nil {
		_ = c.WriteBinary(encodeError(errBadHello))
		c.Close(closePolicy, "bad hello")
		return
	}
	room, p, code := h.join(hl.room, hl.name, hl.preset)
	if p == nil {
		_ = c.WriteBinary(encodeError(code))
		c.Close(closePolicy, "full")
		return
	}
	done := make(chan struct{})
	go writer(c, p.out, done)
	// Leaving closes the player's queue, which ends the writer; then wait for it.
	defer func() { <-done }()
	defer h.leave(room, p)

	limit := newBucket(MsgBurst, MsgPerSecond, time.Now())
	signals := newBucket(SignalBurst, SignalPerSecond, time.Now())
	for {
		msg, err := c.ReadMessage()
		if err != nil {
			var ce *closeError
			if !errors.As(err, &ce) {
				c.Close(closeNormal, "")
			}
			return
		}
		if !limit.take(time.Now()) {
			_ = c.WriteBinary(encodeError(errRateLimited))
			c.Close(closePolicy, "rate limited")
			return
		}
		var a action
		switch msg[0] {
		case msgInput:
			in, err := parseInput(msg)
			if err != nil {
				c.Close(closePolicy, "bad input")
				return
			}
			a = action{p: p, in: &in}
		case msgCommand:
			cmd, err := parseCommand(msg)
			if err != nil {
				c.Close(closePolicy, "bad command")
				return
			}
			a = action{p: p, cmd: &cmd}
		case msgSignal:
			sig, err := parseSignal(msg)
			if err != nil {
				c.Close(closePolicy, "bad signal")
				return
			}
			if !signals.take(time.Now()) {
				continue // a flood of signals is dropped, not relayed
			}
			a = action{p: p, sig: &sig}
		default:
			c.Close(closePolicy, "unexpected message")
			return
		}
		select {
		case room.actions <- a:
		default:
			// The room is backed up; dropping one input is better than blocking.
		}
	}
}

// writer drains a player's queue onto the socket and keeps it alive with pings.
func writer(c *Conn, out <-chan []byte, done chan<- struct{}) {
	defer close(done)
	ping := time.NewTicker(PingEvery)
	defer ping.Stop()
	for {
		select {
		case b, ok := <-out:
			if !ok {
				c.Close(closeNormal, "")
				return
			}
			if err := c.WriteBinary(b); err != nil {
				c.Close(closeNormal, "")
				return
			}
		case <-ping.C:
			if err := c.Ping(); err != nil {
				return
			}
		}
	}
}
