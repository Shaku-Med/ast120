package main

import (
	"testing"

	"ast120/sim"
)

func TestVoteArgIsValidated(t *testing.T) {
	for _, c := range []struct {
		arg int
		ok  bool
	}{{0, true}, {sim.MoonID, true}, {sim.EarthID, false}, {sim.MarsID, false}, {200, false}, {255, false}} {
		_, err := parseCommand([]byte{msgCommand, cmdVote, byte(c.arg)})
		if (err == nil) != c.ok {
			t.Errorf("vote %d: err %v, want ok=%v", c.arg, err, c.ok)
		}
	}
	if _, err := parseCommand([]byte{msgCommand, cmdVoice + 1, 0}); err == nil {
		t.Error("command past cmdVoice was accepted")
	}
}

func TestRoomTargetNeedsEveryone(t *testing.T) {
	r := newRoom("vote", nil)
	a, _ := r.join("Ada", 0)
	b, _ := r.join("Grace", 0)

	cmd(r, a, cmdVote, sim.MoonID)
	if r.target != 0 || a.vessel.flight.Target != nil {
		t.Fatal("one vote out of two set the room target")
	}
	cmd(r, b, cmdVote, sim.MoonID)
	if r.target != sim.MoonID {
		t.Fatalf("both voted for the Moon, target %d", r.target)
	}
	for _, p := range []*Player{a, b} {
		if f := p.vessel.flight; f.Target == nil || f.Target.ID != sim.MoonID {
			t.Fatalf("%s's flight did not get the Moon as its target", p.name)
		}
	}

	// A newcomer has not voted yet, so the room no longer agrees.
	c, _ := r.join("Katherine", 0)
	if r.target != 0 || c.vessel.flight.Target != nil || a.vessel.flight.Target != nil {
		t.Fatal("the target survived someone joining without a vote")
	}
	cmd(r, c, cmdVote, sim.MoonID)
	if r.target != sim.MoonID || c.vessel.flight.Target == nil {
		t.Fatal("the room did not agree once everyone voted")
	}
	// Leaving does not need a vote; changing your mind clears the target.
	r.leave(c)
	if r.target != sim.MoonID {
		t.Fatal("a leaver broke an agreement the rest still share")
	}
	cmd(r, b, cmdVote, 0)
	if r.target != 0 {
		t.Fatal("withdrawing a vote kept the target")
	}

	// Passengers vote too, and fresh rockets pick up the agreed target.
	cmd(r, b, cmdBoard, a.vessel.id)
	cmd(r, b, cmdVote, sim.MoonID)
	if r.target != sim.MoonID {
		t.Fatal("a passenger's vote did not count")
	}
	cmd(r, a, cmdReset, 1)
	if f := a.vessel.flight; f.Target == nil || f.Target.ID != sim.MoonID {
		t.Fatal("a reset rocket lost the room target")
	}
}

func TestRosterCarriesVotesAndTarget(t *testing.T) {
	r := newRoom("roster", nil)
	a, _ := r.join("Ada", 0)
	cmd(r, a, cmdVote, sim.MoonID)
	msg := encodeRoster(0, r.target, []rosterEntry{{slot: a.slot, vote: a.vote, name: a.name}})
	if msg[2] != sim.MoonID || msg[4+7] != sim.MoonID {
		t.Fatalf("roster target %d, vote %d", msg[2], msg[4+7])
	}
}

func TestVoteSpamIsThrottled(t *testing.T) {
	r := newRoom("spam", nil)
	a, _ := r.join("Ada", 0)
	b, _ := r.join("Grace", 0)
	cmd(r, b, cmdVote, sim.MoonID)

	changes, last := 0, r.target
	for i := range 40 {
		cmd(r, a, cmdVote, sim.MoonID*(1-i%2))
		if r.target != last {
			changes, last = changes+1, r.target
		}
	}
	if changes > VoteBurst {
		t.Fatalf("40 vote toggles changed the room target %d times, want at most %d", changes, VoteBurst)
	}
	if changes == 0 {
		t.Fatal("no vote got through at all")
	}
}
