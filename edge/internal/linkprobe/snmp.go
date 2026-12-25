package linkprobe

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"
)

// A minimal SNMP v2c GET: one request for a few OIDs, numeric results only. Enough to read radio signal levels
// without a dependency; anything else (walks, v3) is out of scope.

const (
	tagInt       = 0x02
	tagOctets    = 0x04
	tagNull      = 0x05
	tagOID       = 0x06
	tagSeq       = 0x30
	tagCounter   = 0x41
	tagGauge     = 0x42
	tagTicks     = 0x43
	tagCounter64 = 0x46
	tagGet       = 0xa0
	tagResponse  = 0xa2
	noSuchObj    = 0x80
	noSuchInst   = 0x81
)

func tlv(tag byte, body []byte) []byte {
	n := len(body)
	switch {
	case n < 0x80:
		return append([]byte{tag, byte(n)}, body...)
	case n < 0x100:
		return append([]byte{tag, 0x81, byte(n)}, body...)
	default:
		return append([]byte{tag, 0x82, byte(n >> 8), byte(n)}, body...)
	}
}

func encInt(v int64) []byte {
	b := make([]byte, 8)
	binary.BigEndian.PutUint64(b, uint64(v))
	i := 0
	for i < 7 && (b[i] == 0 && b[i+1]&0x80 == 0 || b[i] == 0xff && b[i+1]&0x80 != 0) {
		i++
	}
	return tlv(tagInt, b[i:])
}

func encOID(oid string) ([]byte, error) {
	parts := strings.Split(strings.TrimPrefix(oid, "."), ".")
	if len(parts) < 2 {
		return nil, fmt.Errorf("snmp: bad OID %q", oid)
	}
	var nums []uint64
	for _, p := range parts {
		v, err := strconv.ParseUint(p, 10, 32)
		if err != nil {
			return nil, fmt.Errorf("snmp: bad OID %q", oid)
		}
		nums = append(nums, v)
	}
	body := []byte{byte(nums[0]*40 + nums[1])}
	for _, v := range nums[2:] {
		var tmp []byte
		tmp = append(tmp, byte(v&0x7f))
		for v >>= 7; v > 0; v >>= 7 {
			tmp = append([]byte{byte(v&0x7f) | 0x80}, tmp...)
		}
		body = append(body, tmp...)
	}
	return tlv(tagOID, body), nil
}

func decOID(b []byte) string {
	if len(b) == 0 {
		return ""
	}
	parts := []string{strconv.Itoa(int(b[0]) / 40), strconv.Itoa(int(b[0]) % 40)}
	var v uint64
	for _, c := range b[1:] {
		v = v<<7 | uint64(c&0x7f)
		if c&0x80 == 0 {
			parts = append(parts, strconv.FormatUint(v, 10))
			v = 0
		}
	}
	return strings.Join(parts, ".")
}

// readTLV returns the tag, the body and the rest.
func readTLV(b []byte) (byte, []byte, []byte, error) {
	if len(b) < 2 {
		return 0, nil, nil, errors.New("snmp: short packet")
	}
	tag, n, off := b[0], int(b[1]), 2
	if n&0x80 != 0 {
		k := n & 0x7f
		if k == 0 || k > 3 || len(b) < 2+k {
			return 0, nil, nil, errors.New("snmp: bad length")
		}
		n = 0
		for _, c := range b[2 : 2+k] {
			n = n<<8 | int(c)
		}
		off = 2 + k
	}
	if len(b) < off+n {
		return 0, nil, nil, errors.New("snmp: truncated")
	}
	return tag, b[off : off+n], b[off+n:], nil
}

func decInt(b []byte, signed bool) int64 {
	var v int64
	if signed && len(b) > 0 && b[0]&0x80 != 0 {
		v = -1
	}
	for _, c := range b {
		v = v<<8 | int64(c)
	}
	return v
}

func buildGet(community string, id int32, oids []string) ([]byte, error) {
	var binds []byte
	for _, o := range oids {
		eo, err := encOID(o)
		if err != nil {
			return nil, err
		}
		binds = append(binds, tlv(tagSeq, append(eo, tagNull, 0))...)
	}
	pdu := tlv(tagGet, append(append(append(encInt(int64(id)), encInt(0)...), encInt(0)...), tlv(tagSeq, binds)...))
	return tlv(tagSeq, append(append(encInt(1), tlv(tagOctets, []byte(community))...), pdu...)), nil // version 1 = v2c
}

// parseResponse returns numeric values by OID.
func parseResponse(b []byte, wantID int32) (map[string]float64, error) {
	_, msg, _, err := readTLV(b)
	if err != nil {
		return nil, err
	}
	_, _, msg, err = readTLV(msg) // version
	if err != nil {
		return nil, err
	}
	_, _, msg, err = readTLV(msg) // community
	if err != nil {
		return nil, err
	}
	tag, pdu, _, err := readTLV(msg)
	if err != nil || tag != tagResponse {
		return nil, errors.New("snmp: not a response")
	}
	_, idb, pdu, err := readTLV(pdu)
	if err != nil || int32(decInt(idb, true)) != wantID {
		return nil, errors.New("snmp: response to another request")
	}
	_, st, pdu, err := readTLV(pdu)
	if err != nil {
		return nil, err
	}
	if code := decInt(st, true); code != 0 {
		return nil, fmt.Errorf("snmp: agent error status %d", code)
	}
	_, _, pdu, err = readTLV(pdu) // error index
	if err != nil {
		return nil, err
	}
	_, binds, _, err := readTLV(pdu)
	if err != nil {
		return nil, err
	}
	out := map[string]float64{}
	for len(binds) > 0 {
		var bind []byte
		_, bind, binds, err = readTLV(binds)
		if err != nil {
			return nil, err
		}
		_, oidb, rest, err := readTLV(bind)
		if err != nil {
			return nil, err
		}
		vt, vb, _, err := readTLV(rest)
		if err != nil {
			return nil, err
		}
		switch vt {
		case tagInt:
			out[decOID(oidb)] = float64(decInt(vb, true))
		case tagCounter, tagGauge, tagTicks, tagCounter64:
			out[decOID(oidb)] = float64(decInt(vb, false))
		case noSuchObj, noSuchInst:
		default:
			// Some radios report levels as strings ("-61"); take them when they are numbers.
			if v, err := strconv.ParseFloat(strings.TrimSpace(string(vb)), 64); err == nil {
				out[decOID(oidb)] = v
			}
		}
	}
	return out, nil
}

// snmpGet reads oids (name -> OID) from an agent and returns the values by name.
func snmpGet(ctx context.Context, addr, community string, oids map[string]string, timeout time.Duration) (map[string]float64, error) {
	names := make([]string, 0, len(oids))
	list := make([]string, 0, len(oids))
	for name, oid := range oids {
		names = append(names, name)
		list = append(list, strings.TrimPrefix(oid, "."))
	}
	var rb [4]byte
	_, _ = rand.Read(rb[:])
	id := int32(binary.BigEndian.Uint32(rb[:]) & 0x7fffffff)
	req, err := buildGet(community, id, list)
	if err != nil {
		return nil, err
	}
	var d net.Dialer
	c, err := d.DialContext(ctx, "udp", addr)
	if err != nil {
		return nil, err
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(timeout))
	if _, err := c.Write(req); err != nil {
		return nil, err
	}
	buf := make([]byte, 65535)
	n, err := c.Read(buf)
	if err != nil {
		return nil, err
	}
	vals, err := parseResponse(buf[:n], id)
	if err != nil {
		return nil, err
	}
	out := map[string]float64{}
	for i, name := range names {
		if v, ok := vals[list[i]]; ok {
			out[name] = v
		}
	}
	return out, nil
}
