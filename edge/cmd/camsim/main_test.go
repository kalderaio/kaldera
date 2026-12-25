package main

import (
	"bytes"
	"image/jpeg"
	"testing"
	"time"
)

func TestThermalStillCarriesItsSpan(t *testing.T) {
	b, err := encode(frame("thermal", "T", time.Unix(1_800_000_000, 0)))
	if err != nil {
		t.Fatal(err)
	}
	c := withComment(b, "kal-thermal palette=ironbow min=0 max=450")
	if !bytes.Contains(c[:64], []byte("kal-thermal palette=ironbow min=0 max=450")) || c[2] != 0xFF || c[3] != 0xFE {
		t.Fatalf("no comment segment: % x", c[:8])
	}
	if _, err := jpeg.Decode(bytes.NewReader(c)); err != nil {
		t.Fatalf("not a JPEG with the comment: %v", err)
	}
}
