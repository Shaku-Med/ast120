package main

import (
	"bytes"
	"testing"
)

func TestSignalEnvelope(t *testing.T) {
	for _, c := range []struct {
		msg []byte
		ok  bool
	}{
		{[]byte{msgSignal, 1, '{'}, true},
		{[]byte{msgSignal, 1}, false},
		{[]byte{msgSignal, MaxPlayers, '{'}, false},
		{append([]byte{msgSignal, 0}, make([]byte, MaxSignal+1)...), false},
		{append([]byte{msgSignal, 0}, make([]byte, MaxSignal)...), true},
	} {
		if _, err := parseSignal(c.msg); (err == nil) != c.ok {
			t.Errorf("len %d to %d: err %v, want ok=%v", len(c.msg), c.msg[1], err, c.ok)
		}
	}
	for _, arg := range []int{2, 255} {
		if _, err := parseCommand([]byte{msgCommand, cmdVoice, byte(arg)}); err == nil {
			t.Errorf("voice arg %d accepted", arg)
		}
	}
}

// pending drains p's queue and returns the last relayed signal in it, or nil.
func pending(p *Player) []byte {
	var last []byte
	for {
		select {
		case b := <-p.out:
			if b[0] == msgSignalIn {
				last = b
			}
		default:
			return last
		}
	}
}

func TestSignalsOnlyBetweenPilotsInVoice(t *testing.T) {
	r := newRoom("voice", nil)
	a, _ := r.join("Ada", 0)
	b, _ := r.join("Grace", 0)
	sig := func(from, to *Player) { r.apply(action{p: from, sig: &signal{to.slot, []byte(`{"type":"offer"}`)}}) }

	sig(a, b)
	if m := pending(b); m != nil {
		t.Fatalf("relayed before anyone joined voice: %v", m)
	}
	cmd(r, a, cmdVoice, 1)
	sig(a, b)
	if m := pending(b); m != nil {
		t.Fatal("relayed to someone who never joined voice")
	}
	cmd(r, b, cmdVoice, 1)
	sig(a, b)
	m := pending(b)
	if m == nil || m[0] != msgSignalIn || int(m[1]) != a.slot || !bytes.Equal(m[2:], []byte(`{"type":"offer"}`)) {
		t.Fatalf("relayed %v", m)
	}
	sig(a, a)
	if pending(a) != nil {
		t.Error("a signal to yourself was relayed")
	}
	cmd(r, b, cmdVoice, 0)
	sig(a, b)
	if pending(b) != nil {
		t.Error("relayed after leaving voice")
	}
}

func TestRosterCarriesVoiceFlag(t *testing.T) {
	msg := encodeRoster(0, 0, []rosterEntry{{slot: 3, voice: true, commander: true, name: "Ada"}})
	if flags := msg[4+3]; flags != 3 {
		t.Errorf("flags %b, want commander and voice", flags)
	}
}
