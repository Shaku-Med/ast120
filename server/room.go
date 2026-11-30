package main

import (
	"math"
	"sync"
	"time"

	"ast120/sim"
)

const (
	MaxPlayers      = 8
	CrewSeats       = 4 // people per capsule
	MaxRooms        = 32
	TickRate        = 50 // Hz, physics
	SnapshotRate    = 20 // Hz, on the wire (spec section 6)
	OrbitRate       = 2  // Hz, predicted path
	InputTimeout    = 300 * time.Millisecond
	PadSpacingDeg   = 0.02 // pads in one complex, about 2.2 km apart; mirrored in web/src/net/protocol.ts
	sendQueue       = 48
	VoteBurst       = 4  // destination votes a player can change at once
	VotePerSecond   = 1  // refill rate; every change can post a room event to everyone
	SignalBurst     = 20 // WebRTC signals a pilot can send at once: an offer plus trickle ICE; well under sendQueue
	SignalPerSecond = 8
)

// Player is one connected client. The room goroutine owns everything here except
// out, which the writer goroutine drains.
type Player struct {
	slot    int
	name    string
	vessel  *Vessel
	seat    int
	vote    int // destination body id, 0 for no preference
	voice   bool
	votes   bucket
	axes    input
	axesAt  time.Time
	out     chan []byte
	dropped bool
}

// Vessel is one rocket and the crew riding it. crew[0] is the commander, the
// only one whose stick and commands reach the flight; everyone else rides along.
type Vessel struct {
	id     int
	preset int
	flight *sim.Flight
	crew   []*Player
	phase  sim.Phase
}

func (v *Vessel) commander() *Player { return v.crew[0] }

func (v *Vessel) onPad() bool { return v.flight.Phase == sim.Prelaunch }

func (v *Vessel) freeSeat() int {
	for s := 0; s < CrewSeats; s++ {
		taken := false
		for _, p := range v.crew {
			taken = taken || p.seat == s
		}
		if !taken {
			return s
		}
	}
	return -1
}

// send queues a message without blocking the tick. A client that cannot keep up
// is dropped rather than slowing everyone else.
func (p *Player) send(b []byte) {
	if p.dropped {
		return
	}
	select {
	case p.out <- b:
	default:
		p.dropped = true
		close(p.out)
	}
}

type action struct {
	p   *Player
	in  *input
	cmd *command
	sig *signal
}

// Room is one shared session: one clock, one warp vote, up to MaxPlayers people
// in up to MaxPlayers vessels.
type Room struct {
	name     string
	hub      *Hub
	mu       sync.Mutex
	sys      *sim.System
	session  *sim.Session
	target   int // destination everyone agreed on, 0 for none
	presets  []sim.Preset
	players  [MaxPlayers]*Player
	vessels  [MaxPlayers]*Vessel
	actions  chan action
	quit     chan struct{}
	dirty    bool
	warpSeen int
	pending  []wireEvent
}

func newRoom(name string, hub *Hub) *Room {
	sys := sim.NewSolarSystem()
	return &Room{
		name:    name,
		hub:     hub,
		sys:     sys,
		session: sim.NewSession(sys.Earth),
		presets: sim.Presets(),
		actions: make(chan action, 256),
		quit:    make(chan struct{}),
	}
}

// padLongitude lays the pads out alternately east and west of the first one, so
// a full room stays within sight of each other: 0, +1, −1, +2, −2 …
func padLongitude(id int) float64 {
	k := (id + 1) / 2
	if id%2 == 0 {
		k = -k
	}
	return float64(k) * PadSpacingDeg * math.Pi / 180
}

// rollOut puts a fresh rocket on the lowest free pad with p in command. There is
// always a free id because every vessel has at least one person aboard.
func (r *Room) rollOut(p *Player, preset int) {
	for id, v := range r.vessels {
		if v != nil {
			continue
		}
		v = &Vessel{id: id, preset: preset, crew: []*Player{p}}
		v.flight = r.session.Join(r.presets[preset], padLongitude(id))
		v.flight.SetTarget(r.targetBody())
		r.vessels[id] = v
		p.vessel, p.seat = v, 0
		r.dirty = true
		return
	}
}

// disembark takes p off its vessel. The next crew member takes command, and a
// vessel left empty is removed from the session.
func (r *Room) disembark(p *Player) {
	v := p.vessel
	if v == nil {
		return
	}
	kept := v.crew[:0]
	for _, q := range v.crew {
		if q != p {
			kept = append(kept, q)
		}
	}
	clear(v.crew[len(kept):])
	v.crew = kept
	if len(v.crew) == 0 {
		r.session.Leave(v.flight)
		r.vessels[v.id] = nil
	}
	p.vessel = nil
	r.dirty = true
}

// targetBody is the agreed destination, nil while there is none.
func (r *Room) targetBody() *sim.Body {
	if r.target == 0 {
		return nil
	}
	return r.sys.Body(r.target)
}

// agree recomputes the room destination: a body only once every person in the
// room has voted for it. Flights already committed to a transfer keep flying it.
func (r *Room) agree() {
	target, n := -1, 0
	for _, p := range r.players {
		if p == nil {
			continue
		}
		n++
		if target == -1 {
			target = p.vote
		} else if p.vote != target {
			target = 0
		}
	}
	if n == 0 || target < 0 {
		target = 0
	}
	if target == r.target {
		return
	}
	r.target = target
	body := r.targetBody()
	for _, v := range r.vessels {
		if v != nil {
			v.flight.SetTarget(body)
		}
	}
	text := "No agreed destination"
	if target != 0 {
		text = "Room agreed on the " + body.Name
	}
	r.pending = append(r.pending, wireEvent{roomSlot, sim.Event{Time: r.session.Clock.Now(), Kind: "target", Text: text}})
	r.dirty = true
}

// board moves p into another vessel's free seat. Both rockets must still be on
// the pad: nobody steps out of a flying rocket or into one.
func (r *Room) board(p *Player, id int) bool {
	if id < 0 || id >= MaxPlayers {
		return false
	}
	to := r.vessels[id]
	if to == nil || to == p.vessel || !to.onPad() || !p.vessel.onPad() {
		return false
	}
	seat := to.freeSeat()
	if seat < 0 {
		return false
	}
	r.disembark(p)
	to.crew = append(to.crew, p)
	p.vessel, p.seat = to, seat
	r.dirty = true
	return true
}

// join takes a free slot and rolls out the player's own rocket, or reports the
// room as full.
func (r *Room) join(name string, preset int) (*Player, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i, p := range r.players {
		if p != nil {
			continue
		}
		pl := &Player{slot: i, name: name, out: make(chan []byte, sendQueue), votes: newBucket(VoteBurst, VotePerSecond, time.Now())}
		r.rollOut(pl, preset)
		r.players[i] = pl
		r.agree()
		pl.send(encodeWelcome(i, MaxPlayers, r.name))
		return pl, true
	}
	return nil, false
}

// leave frees the slot. The hub closes the room once it is empty.
func (r *Room) leave(p *Player) (empty bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.players[p.slot] == p {
		r.players[p.slot] = nil
		r.disembark(p)
		r.agree()
		if !p.dropped {
			p.dropped = true
			close(p.out)
		}
	}
	for _, q := range r.players {
		if q != nil {
			return false
		}
	}
	return true
}

func (r *Room) apply(a action) {
	p := a.p
	if r.players[p.slot] != p || p.vessel == nil {
		return
	}
	v := p.vessel
	if a.sig != nil {
		// Only between two people who both joined voice, so nobody can be called
		// by someone they never opted in to hear.
		if q := r.players[a.sig.to]; q != nil && q != p && p.voice && q.voice {
			q.send(encodeSignal(p.slot, a.sig.data))
		}
		return
	}
	if a.in != nil {
		p.axes = *a.in
		p.axesAt = time.Now()
		return
	}
	c := a.cmd
	if c.cmd == cmdVote {
		// parseCommand already rejected anything that is not a destination.
		if p.vote != c.arg && p.votes.take(time.Now()) {
			p.vote = c.arg
			r.dirty = true
			r.agree()
		}
		return
	}
	if c.cmd == cmdVoice {
		if on := c.arg == 1; on != p.voice {
			p.voice = on
			r.dirty = true
		}
		return
	}
	if c.cmd == cmdBoard {
		if c.arg != boardOwn {
			r.board(p, c.arg)
		} else if len(v.crew) > 1 && v.onPad() {
			r.disembark(p)
			r.rollOut(p, v.preset)
		}
		return
	}
	if v.commander() != p {
		return
	}
	f := v.flight
	switch c.cmd {
	case cmdLaunch:
		f.Launch()
	case cmdStage:
		f.Stage()
	case cmdMode:
		f.SetMode(c.arg)
	case cmdWarp:
		if c.arg < len(sim.WarpLevels) {
			f.SetWarpLevel(c.arg)
			r.dirty = true
		}
	case cmdReset:
		if c.arg < len(r.presets) {
			v.preset = c.arg
			v.flight = r.session.Replace(f, r.presets[c.arg])
			v.flight.SetTarget(r.targetBody())
			r.dirty = true
		}
	case cmdThrottle:
		f.SetThrottle(float64(c.arg) / 255)
	}
}

// run is the room's tick loop: 50 Hz physics, 20 Hz snapshots, 2 Hz orbits.
func (r *Room) run() {
	tick := time.NewTicker(time.Second / TickRate)
	defer tick.Stop()
	dt := 1.0 / TickRate
	var snapAcc, orbitAcc float64
	telemetry := make([]float64, sim.TelemetryLen)
	var orbit []float64
	for {
		select {
		case <-r.quit:
			return
		case a := <-r.actions:
			r.mu.Lock()
			r.apply(a)
			r.mu.Unlock()
		case <-tick.C:
			r.mu.Lock()
			now := time.Now()
			for _, v := range r.vessels {
				if v == nil {
					continue
				}
				p := v.commander()
				in := p.axes
				if now.Sub(p.axesAt) > InputTimeout {
					in = input{}
				}
				v.flight.Input(in.pitch, in.yaw, in.throttle, dt)
			}
			r.session.Update(dt)
			r.collectEvents()
			snapAcc += dt
			orbitAcc += dt
			if snapAcc >= 1.0/SnapshotRate-1e-9 {
				snapAcc -= 1.0 / SnapshotRate
				withOrbit := orbitAcc >= 1.0/OrbitRate-1e-9
				if withOrbit {
					orbitAcc = 0
				}
				r.broadcast(telemetry, withOrbit, &orbit)
			}
			r.mu.Unlock()
		}
	}
}

func (r *Room) collectEvents() {
	for _, v := range r.vessels {
		if v == nil {
			continue
		}
		for _, e := range v.flight.DrainEvents() {
			r.pending = append(r.pending, wireEvent{v.id, e})
		}
	}
}

func (r *Room) broadcast(telemetry []float64, withOrbit bool, orbit *[]float64) {
	var traffic []trafficEntry
	for _, v := range r.vessels {
		if v == nil {
			continue
		}
		t := v.flight.Telemetry()
		traffic = append(traffic, trafficEntry{
			slot: v.id, preset: v.preset, stage: t.Stage, phase: int(t.Phase),
			burning:  t.Phase == sim.Flying && t.Throttle > 0 && t.StageFuel > 0,
			throttle: t.Throttle, r: t.R, v: t.V, dir: t.Dir,
		})
		if t.Phase != v.phase {
			v.phase = t.Phase
			r.dirty = true
		}
	}
	// The session warp moves when a member's physics limit kicks in; resend then.
	if lvl := r.session.WarpLevel(); lvl != r.warpSeen {
		r.warpSeen = lvl
		r.dirty = true
	}
	var rosterMsg, eventsMsg []byte
	if r.dirty {
		var roster []rosterEntry
		for _, p := range r.players {
			if p != nil && p.vessel != nil {
				v := p.vessel
				roster = append(roster, rosterEntry{p.slot, v.id, p.seat, v.preset, v.flight.WarpLevel(), int(v.phase), p.vote, v.commander() == p, p.voice, p.name})
			}
		}
		rosterMsg = encodeRoster(r.session.WarpLevel(), r.target, roster)
		r.dirty = false
	}
	if len(r.pending) > 0 {
		eventsMsg = encodeEvents(r.pending)
		r.pending = r.pending[:0]
	}
	now := r.session.Clock.Now()
	for _, v := range r.vessels {
		if v == nil {
			continue
		}
		// Encoded once per vessel: the whole crew rides the same copy.
		tel := encodeFloats(msgTelemetry, sim.PackTelemetry(v.flight.Telemetry(), telemetry))
		// Interest management: traffic is in one Earth-centred frame, and a room
		// holds eight vessels, so everyone is relevant. A radius or SOI filter goes
		// here once rooms grow.
		others := make([]trafficEntry, 0, len(traffic))
		for _, e := range traffic {
			if e.slot != v.id {
				others = append(others, e)
			}
		}
		tr := encodeTraffic(now, others)
		var orb []byte
		if withOrbit {
			*orbit = v.flight.PackOrbit(*orbit)
			orb = encodeOrbit(*orbit)
		}
		for _, p := range v.crew {
			p.send(tel)
			p.send(tr)
			if rosterMsg != nil {
				p.send(rosterMsg)
			}
			if eventsMsg != nil {
				p.send(eventsMsg)
			}
			if orb != nil {
				p.send(orb)
			}
		}
	}
}
