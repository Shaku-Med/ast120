package main

import (
	"fmt"
	"testing"

	"ast120/sim"
)

func cmd(r *Room, p *Player, c, arg int) { r.apply(action{p: p, cmd: &command{c, arg}}) }

func TestBoardingSharesOneRocket(t *testing.T) {
	r := newRoom("crew", nil)
	a, _ := r.join("Ada", 0)
	b, _ := r.join("Grace", 1)
	if a.vessel == b.vessel {
		t.Fatal("each pilot should roll out their own rocket")
	}
	cmd(r, b, cmdBoard, a.vessel.id)
	if b.vessel != a.vessel || b.seat != 1 || len(r.session.Flights) != 1 {
		t.Fatalf("b should sit in seat 1 of a's rocket (seat %d, %d flights)", b.seat, len(r.session.Flights))
	}

	// Only the commander flies it.
	cmd(r, b, cmdLaunch, 0)
	if a.vessel.flight.Phase != sim.Prelaunch {
		t.Fatal("a passenger launched the rocket")
	}
	cmd(r, a, cmdLaunch, 0)
	if a.vessel.flight.Phase != sim.Countdown {
		t.Fatal("the commander could not launch")
	}

	// Nobody steps out of, or into, a rocket that has launched.
	cmd(r, b, cmdBoard, boardOwn)
	if b.vessel != a.vessel {
		t.Fatal("b left a rocket after launch")
	}
	c, _ := r.join("Katherine", 0)
	cmd(r, c, cmdBoard, a.vessel.id)
	if c.vessel == a.vessel {
		t.Fatal("c boarded a rocket after launch")
	}
}

func TestCapsuleHoldsFour(t *testing.T) {
	r := newRoom("full", nil)
	host, _ := r.join("Host", 0)
	var crew []*Player
	for i := 0; i < CrewSeats; i++ {
		p, _ := r.join(fmt.Sprintf("Crew%d", i), 0)
		cmd(r, p, cmdBoard, host.vessel.id)
		crew = append(crew, p)
	}
	if n := len(host.vessel.crew); n != CrewSeats {
		t.Fatalf("capsule holds %d, want %d", n, CrewSeats)
	}
	last := crew[len(crew)-1]
	if last.vessel == host.vessel {
		t.Fatal("a fifth person got a seat")
	}
	seats := map[int]bool{}
	for _, p := range host.vessel.crew {
		if seats[p.seat] {
			t.Fatalf("seat %d given twice", p.seat)
		}
		seats[p.seat] = true
	}
}

func TestCommandPassesOnWhenTheCommanderLeaves(t *testing.T) {
	r := newRoom("handover", nil)
	a, _ := r.join("Ada", 0)
	b, _ := r.join("Grace", 0)
	v := a.vessel
	cmd(r, b, cmdBoard, v.id)
	r.leave(a)
	if v.commander() != b || r.vessels[v.id] != v {
		t.Fatal("b should command the same rocket once a leaves")
	}
	// A newcomer gets a fresh pad, not the occupied one.
	c, _ := r.join("Katherine", 0)
	if c.vessel == v || c.vessel.id == v.id {
		t.Fatalf("newcomer was put on pad %d, already taken", c.vessel.id)
	}
	// Stepping back out rolls out a rocket of the same type.
	d, _ := r.join("Mae", 0)
	cmd(r, d, cmdBoard, v.id)
	cmd(r, d, cmdBoard, boardOwn)
	if d.vessel == v || d.vessel.commander() != d || len(v.crew) != 1 {
		t.Fatal("stepping out should give d a rocket of their own")
	}
	r.leave(b)
	if r.vessels[v.id] != nil {
		t.Fatal("an empty rocket stayed in the session")
	}
}

func TestBoardRejectsBadTargets(t *testing.T) {
	r := newRoom("bad", nil)
	a, _ := r.join("Ada", 0)
	own := a.vessel
	for _, id := range []int{-1, MaxPlayers, 200, own.id} {
		cmd(r, a, cmdBoard, id)
		if a.vessel != own {
			t.Fatalf("board %d moved the pilot", id)
		}
	}
	// Alone in your own rocket there is nothing to step out of.
	cmd(r, a, cmdBoard, boardOwn)
	if a.vessel != own || len(r.session.Flights) != 1 {
		t.Fatal("stepping out of a solo rocket should do nothing")
	}
}
