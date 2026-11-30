package main

import (
	"encoding/binary"
	"errors"
	"math"
	"regexp"

	"ast120/sim"
)

// Wire format, all little endian. Mirrored in web/src/net/protocol.ts.
//
// Client to server
//
//	0x01 hello   u8 preset, u8 nameLen, name, u8 roomLen, room
//	0x02 input   i8 pitch, i8 yaw, i8 throttle        (axes ×127)
//	0x03 command u8 cmd, u8 arg       (board: arg = vessel id, 255 = back to your own rocket;
//	                                   vote: arg = destination body id, 0 = no preference;
//	                                   voice: arg = 1 to join the room's voice chat, 0 to leave)
//	0x04 signal  u8 to, payload       (WebRTC offer, answer or ICE candidate for one pilot, opaque here)
//
// Server to client
//
//	0x10 welcome   u8 slot, u8 maxPlayers, u8 roomLen, room
//	0x11 telemetry sim.TelemetryLen × f64             (your vessel)
//	0x12 orbit     u16 points, points × 3 × f64       (your predicted path)
//	0x13 traffic   f64 time, u8 n, n × trafficEntry   (every other vessel, slot = vessel id)
//	0x14 roster    u8 sessionWarp, u8 target, u8 n, n × (u8 slot, u8 vessel, u8 seat, u8 flags, u8 preset, u8 wantWarp, u8 phase, u8 vote, u8 nameLen, name)
//	               flags bit 0: this person commands the vessel, bit 1: this person is in voice chat
//	               target: the destination everyone in the room voted for, 0 until they agree
//	0x15 events    u8 n, n × (f64 t, u8 slot, u8 kindLen, kind, u8 textLen, text)   (slot 255: the whole room)
//	0x16 error     u8 code
//	0x17 signal    u8 from, payload                 (relayed from another pilot in voice chat)
const (
	msgHello     = 0x01
	msgInput     = 0x02
	msgCommand   = 0x03
	msgSignal    = 0x04
	msgWelcome   = 0x10
	msgTelemetry = 0x11
	msgOrbit     = 0x12
	msgTraffic   = 0x13
	msgRoster    = 0x14
	msgEvents    = 0x15
	msgError     = 0x16
	msgSignalIn  = 0x17

	cmdLaunch   = 1
	cmdStage    = 2
	cmdMode     = 3
	cmdWarp     = 4
	cmdReset    = 5
	cmdThrottle = 6
	cmdBoard    = 7
	cmdVote     = 8
	cmdVoice    = 9

	boardOwn = 255
	roomSlot = 255

	errBadHello    = 1
	errRoomFull    = 2
	errServerFull  = 3
	errRateLimited = 4
	errTooMany     = 5

	MaxSignal        = 6000 // bytes of SDP or ICE per signal; an audio only offer is about 2 KB
	maxClientMessage = 2 + MaxSignal
	trafficEntrySize = 6 + 3*8 + 6*4
)

var (
	nameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 _.\-]{0,18}[A-Za-z0-9._\-]$`)
	roomRe = regexp.MustCompile(`^[a-z0-9][a-z0-9\-]{0,15}$`)

	errShort       = errors.New("message too short")
	errUnknown     = errors.New("unknown message")
	errDestination = errors.New("not a destination")
)

type hello struct {
	preset int
	name   string
	room   string
}

func parseHello(b []byte, presets int) (hello, error) {
	if len(b) < 4 || b[0] != msgHello {
		return hello{}, errShort
	}
	h := hello{preset: int(b[1])}
	nl := int(b[2])
	if len(b) < 3+nl+1 {
		return hello{}, errShort
	}
	h.name = string(b[3 : 3+nl])
	rl := int(b[3+nl])
	if len(b) != 4+nl+rl {
		return hello{}, errShort
	}
	h.room = string(b[4+nl:])
	if h.preset >= presets || !nameRe.MatchString(h.name) || !roomRe.MatchString(h.room) {
		return hello{}, errors.New("invalid hello")
	}
	return h, nil
}

type input struct{ pitch, yaw, throttle float64 }

func parseInput(b []byte) (input, error) {
	if len(b) != 4 {
		return input{}, errShort
	}
	ax := func(v byte) float64 { return math.Max(-1, float64(int8(v))/127) }
	return input{ax(b[1]), ax(b[2]), ax(b[3])}, nil
}

type command struct{ cmd, arg int }

func parseCommand(b []byte) (command, error) {
	if len(b) != 3 {
		return command{}, errShort
	}
	c := command{int(b[1]), int(b[2])}
	if c.cmd < cmdLaunch || c.cmd > cmdVoice {
		return command{}, errUnknown
	}
	if c.cmd == cmdVoice && c.arg > 1 {
		return command{}, errUnknown
	}
	if c.cmd == cmdVote && c.arg != 0 && !sim.IsDestination(c.arg) {
		return command{}, errDestination
	}
	return c, nil
}

type signal struct {
	to   int
	data []byte
}

// parseSignal checks the envelope only. The payload is relayed untouched to one
// pilot, whose browser validates it; the server never interprets it.
func parseSignal(b []byte) (signal, error) {
	if len(b) < 3 || len(b) > 2+MaxSignal {
		return signal{}, errShort
	}
	if int(b[1]) >= MaxPlayers {
		return signal{}, errUnknown
	}
	return signal{int(b[1]), append([]byte(nil), b[2:]...)}, nil
}

func encodeSignal(from int, data []byte) []byte {
	return append([]byte{msgSignalIn, byte(from)}, data...)
}

func encodeWelcome(slot, maxPlayers int, room string) []byte {
	b := []byte{msgWelcome, byte(slot), byte(maxPlayers), byte(len(room))}
	return append(b, room...)
}

func encodeError(code int) []byte { return []byte{msgError, byte(code)} }

func encodeFloats(kind byte, vals []float64) []byte {
	b := make([]byte, 1, 1+8*len(vals))
	b[0] = kind
	for _, v := range vals {
		b = binary.LittleEndian.AppendUint64(b, math.Float64bits(v))
	}
	return b
}

func encodeOrbit(pts []float64) []byte {
	n := len(pts) / 3
	b := make([]byte, 3, 3+8*len(pts))
	b[0] = msgOrbit
	binary.LittleEndian.PutUint16(b[1:], uint16(n))
	for _, v := range pts[:3*n] {
		b = binary.LittleEndian.AppendUint64(b, math.Float64bits(v))
	}
	return b
}

type trafficEntry struct {
	slot, preset, stage, phase int
	burning                    bool
	throttle                   float64
	r                          sim.Vec3
	v, dir                     sim.Vec3
}

func appendF32(b []byte, v float64) []byte {
	return binary.LittleEndian.AppendUint32(b, math.Float32bits(float32(v)))
}

func encodeTraffic(now float64, list []trafficEntry) []byte {
	b := make([]byte, 0, 10+trafficEntrySize*len(list))
	b = append(b, msgTraffic)
	b = binary.LittleEndian.AppendUint64(b, math.Float64bits(now))
	b = append(b, byte(len(list)))
	for _, e := range list {
		flags := byte(0)
		if e.burning {
			flags = 1
		}
		b = append(b, byte(e.slot), byte(e.preset), byte(e.stage), byte(e.phase), flags, byte(math.Round(e.throttle*255)))
		for _, v := range []float64{e.r.X, e.r.Y, e.r.Z} {
			b = binary.LittleEndian.AppendUint64(b, math.Float64bits(v))
		}
		for _, v := range []float64{e.v.X, e.v.Y, e.v.Z, e.dir.X, e.dir.Y, e.dir.Z} {
			b = appendF32(b, v)
		}
	}
	return b
}

type rosterEntry struct {
	slot, vessel, seat, preset, wantWarp, phase, vote int
	commander, voice                                  bool
	name                                              string
}

func encodeRoster(sessionWarp, target int, list []rosterEntry) []byte {
	b := []byte{msgRoster, byte(sessionWarp), byte(target), byte(len(list))}
	for _, e := range list {
		flags := byte(0)
		if e.commander {
			flags |= 1
		}
		if e.voice {
			flags |= 2
		}
		b = append(b, byte(e.slot), byte(e.vessel), byte(e.seat), flags, byte(e.preset), byte(e.wantWarp), byte(e.phase), byte(e.vote), byte(len(e.name)))
		b = append(b, e.name...)
	}
	return b
}

type wireEvent struct {
	slot int
	ev   sim.Event
}

func clip(s string) string {
	if len(s) > 120 {
		return s[:120]
	}
	return s
}

func encodeEvents(list []wireEvent) []byte {
	if len(list) > 255 {
		list = list[len(list)-255:]
	}
	b := []byte{msgEvents, byte(len(list))}
	for _, e := range list {
		kind, text := clip(e.ev.Kind), clip(e.ev.Text)
		b = binary.LittleEndian.AppendUint64(b, math.Float64bits(e.ev.Time))
		b = append(b, byte(e.slot), byte(len(kind)))
		b = append(b, kind...)
		b = append(b, byte(len(text)))
		b = append(b, text...)
	}
	return b
}
