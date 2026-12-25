package linkprobe

import (
	"bytes"
	"context"
	"encoding/hex"
	"net"
	"testing"
	"time"
)

func TestTCPProbeUpDownAndLoss(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			c.Close()
		}
	}()
	p := &Prober{Probes: []Probe{{LinkID: "link-st01", Target: ln.Addr().String()}}, Timeout: time.Second}
	ctx := context.Background()
	p.Once(ctx)
	s := p.Statuses()[0]
	if !s.Up || s.Loss != 0 || s.LastError != "" {
		t.Fatalf("up: %+v", s)
	}
	ln.Close()
	p.Once(ctx)
	if s = p.Statuses()[0]; !s.Up {
		t.Fatal("one failed attempt must not mark the link down")
	}
	p.Once(ctx)
	p.Once(ctx)
	s = p.Statuses()[0]
	if s.Up || s.LastError == "" || s.Loss != 0.75 {
		t.Fatalf("after 3 failures: %+v", s)
	}
}

func TestSNMPEncoding(t *testing.T) {
	oid, _ := encOID("1.3.6.1.2.1.1.3.0")
	if hex.EncodeToString(oid) != "06082b06010201010300" {
		t.Fatalf("OID: %x", oid)
	}
	if got := hex.EncodeToString(encInt(-61)); got != "0201c3" {
		t.Fatalf("int -61: %s", got)
	}
	if got := hex.EncodeToString(encInt(200)); got != "020200c8" {
		t.Fatalf("int 200: %s", got)
	}
	big, _ := encOID("1.3.6.1.4.1.41112.1.4.5.1.5.1")
	if decOID(big[2:]) != "1.3.6.1.4.1.41112.1.4.5.1.5.1" {
		t.Fatalf("round trip: %s", decOID(big[2:]))
	}
}

// fakeAgent answers one GET with fixed values for the OIDs it knows.
func fakeAgent(t *testing.T, values map[string][]byte, community string) string {
	t.Helper()
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pc.Close() })
	go func() {
		buf := make([]byte, 2048)
		for {
			n, from, err := pc.ReadFrom(buf)
			if err != nil {
				return
			}
			_, msg, _, _ := readTLV(buf[:n])
			_, _, msg, _ = readTLV(msg)
			_, comm, msg, _ := readTLV(msg)
			if !bytes.Equal(comm, []byte(community)) {
				continue // a wrong community gets no answer, as real agents do
			}
			_, pdu, _, _ := readTLV(msg)
			_, idb, pdu, _ := readTLV(pdu)
			_, _, pdu, _ = readTLV(pdu)
			_, _, pdu, _ = readTLV(pdu)
			_, binds, _, _ := readTLV(pdu)
			var out []byte
			for len(binds) > 0 {
				var bind []byte
				_, bind, binds, _ = readTLV(binds)
				_, oidb, _, _ := readTLV(bind)
				v, ok := values[decOID(oidb)]
				if !ok {
					v = []byte{noSuchObj, 0}
				}
				out = append(out, tlv(tagSeq, append(tlv(tagOID, oidb), v...))...)
			}
			resp := tlv(tagResponse, append(append(append(tlv(tagInt, idb), encInt(0)...), encInt(0)...), tlv(tagSeq, out)...))
			pc.WriteTo(tlv(tagSeq, append(append(encInt(1), tlv(tagOctets, comm)...), resp...)), from)
		}
	}()
	return pc.LocalAddr().String()
}

func TestSNMPGet(t *testing.T) {
	addr := fakeAgent(t, map[string][]byte{
		"1.3.6.1.4.1.9.1": encInt(-61),
		"1.3.6.1.4.1.9.2": tlv(tagGauge, []byte{25}),
		"1.3.6.1.4.1.9.3": tlv(tagOctets, []byte("-5.5")),
	}, "office-ro")
	oids := map[string]string{"rssi_dbm": "1.3.6.1.4.1.9.1", "snr_db": ".1.3.6.1.4.1.9.2", "noise": "1.3.6.1.4.1.9.3", "missing": "1.3.6.1.4.1.9.9"}
	got, err := snmpGet(context.Background(), addr, "office-ro", oids, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if got["rssi_dbm"] != -61 || got["snr_db"] != 25 || got["noise"] != -5.5 || len(got) != 3 {
		t.Fatalf("values: %v", got)
	}
	if _, err := snmpGet(context.Background(), addr, "wrong", oids, 300*time.Millisecond); err == nil {
		t.Fatal("a wrong community must time out")
	}
}
