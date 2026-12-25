// Package scream implements the Scream! GCF server protocol over TCP: a client for the gateway and
// a server for the simulator.
//
// The definitions come from the protocol's scream.h (distributed with Earthworm's scream2ew):
//
// Commands, one byte each, sent by the client:
//
//	0xf9  start transmission of blocks as they are received (no arguments)
//	0xfc  identify: reply is BYTE length, BYTE[length] string, BYTE 0
//	0xfe  oldest: reply is WORD (network order), the oldest block sequence number held
//	0xff  resend: argument WORD (network order) block sequence number; reply is that packet
//
// Packets, the same on UDP and TCP:
//
//	Version 31 (1063 bytes): BYTE[1024] GCF block, BYTE 31, BYTE string length, BYTE[32] string,
//	                         WORD sequence, BYTE byte order (1 = network)
//	Version 40 (1077 bytes): BYTE[1024] GCF block, BYTE 40, BYTE byte order, WORD sequence,
//	                         BYTE string length, BYTE[48] string
//
// The version byte comes after the block, so a reader takes 1025 bytes, then the rest for that version.
// The documented v31 fields add up to 1061 bytes while scream.h gives 1063, so v31 packets are read at
// 1063 bytes and their sequence number is treated as unknown until a real capture confirms its offset.
// Recovery by sequence is used only with version 40.
//
// Replies to identify, oldest and resend are not framed as packets, so they cannot share a connection
// with the live stream. The gateway uses one connection for 0xf9 and a second one for recovery.
package scream

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
)

// Command bytes.
const (
	CmdStartXmit = 0xf9
	CmdIdentify  = 0xfc
	CmdOldest    = 0xfe
	CmdResend    = 0xff
)

// Packet sizes and versions.
const (
	BlockLen    = 1024
	V31         = 31
	V40         = 40
	V31Len      = 1063
	V40Len      = 1077
	v40NameLen  = 48
	initialRead = BlockLen + 1
)

// ErrNotAvailable is returned when the server no longer holds a requested block.
var ErrNotAvailable = errors.New("scream: block not available")

// ErrVersion is returned for an unknown protocol version byte.
var ErrVersion = errors.New("scream: unknown protocol version")

// Packet is one block received from Scream!.
type Packet struct {
	Version int
	Seq     uint16
	HasSeq  bool // true when the sequence number is known (version 40)
	Name    string
	Block   []byte // exactly BlockLen bytes
	Raw     []byte // the whole frame as received (V31Len or V40Len bytes), for captures and offline checks
}

// ReadPacket reads one framed packet.
func ReadPacket(r io.Reader) (Packet, error) {
	buf := make([]byte, V40Len)
	if _, err := io.ReadFull(r, buf[:initialRead]); err != nil {
		return Packet{}, err
	}
	return readRest(r, buf)
}

func readRest(r io.Reader, buf []byte) (Packet, error) {
	p := Packet{Version: int(buf[BlockLen])}
	switch p.Version {
	case V40:
		if _, err := io.ReadFull(r, buf[initialRead:V40Len]); err != nil {
			return Packet{}, err
		}
		t := buf[BlockLen:]
		// t[0] version, t[1] byte order, t[2:4] sequence, t[4] name length, t[5:53] name
		p.Seq = binary.BigEndian.Uint16(t[2:4])
		p.HasSeq = true
		n := int(t[4])
		if n > v40NameLen {
			n = v40NameLen
		}
		p.Name = string(t[5 : 5+n])
	case V31:
		if _, err := io.ReadFull(r, buf[initialRead:V31Len]); err != nil {
			return Packet{}, err
		}
		t := buf[BlockLen:]
		n := int(t[1])
		if n > 32 {
			n = 32
		}
		p.Name = string(t[2 : 2+n])
	default:
		return Packet{}, fmt.Errorf("%w: %d", ErrVersion, p.Version)
	}
	n := V40Len
	if p.Version == V31 {
		n = V31Len
	}
	p.Raw = append([]byte(nil), buf[:n]...)
	p.Block = p.Raw[:BlockLen:BlockLen]
	return p, nil
}

// EncodeV40 frames a block as a version 40 packet.
func EncodeV40(block []byte, seq uint16, name string) ([]byte, error) {
	if len(block) != BlockLen {
		return nil, fmt.Errorf("scream: block is %d bytes, want %d", len(block), BlockLen)
	}
	if len(name) > v40NameLen {
		name = name[:v40NameLen]
	}
	out := make([]byte, V40Len)
	copy(out, block)
	t := out[BlockLen:]
	t[0] = V40
	t[1] = 1 // network byte order
	binary.BigEndian.PutUint16(t[2:4], seq)
	t[4] = byte(len(name))
	copy(t[5:], name)
	return out, nil
}

// SeqAfter reports how far b is after a, modulo 2^16. Values of 32768 or more mean b is not after a.
func SeqAfter(a, b uint16) int { return int(b - a) }
