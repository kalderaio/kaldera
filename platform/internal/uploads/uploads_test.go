package uploads

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/jpeg"
	"testing"
	"time"
)

type byteOrder interface {
	binary.ByteOrder
	binary.AppendByteOrder
}

// photo is a JPEG with an EXIF segment as a phone writes it: orientation, the time taken and a camera model.
func photo(t *testing.T, bo byteOrder, order string, offset string) []byte {
	t.Helper()
	var img bytes.Buffer
	if err := jpeg.Encode(&img, image.NewGray(image.Rect(0, 0, 8, 8)), nil); err != nil {
		t.Fatal(err)
	}
	tiff := []byte(order)
	u16 := func(v uint16) { tiff = bo.AppendUint16(tiff, v) }
	u32 := func(v uint32) { tiff = bo.AppendUint32(tiff, v) }
	u16(42)
	u32(8)
	u16(3) // IFD0 at 8 ends at 8+2+36+4 = 50
	u16(0x0110)
	u16(2)
	u32(12)
	u32(80) // model, at 80
	u16(tagOrientation)
	u16(3)
	u32(1)
	u16(6)
	u16(0)
	u16(tagExifIFD)
	u16(4)
	u32(1)
	u32(50)
	u32(0)
	u16(2) // the EXIF IFD at 50 ends at 80
	u16(tagTaken)
	u16(2)
	u32(20)
	u32(92)
	u16(tagOffset)
	u16(2)
	u32(uint32(len(offset)))
	u32(112)
	u32(0)
	tiff = append(tiff, "SecretPhone\x00"...)
	tiff = append(tiff, "2026:11:28 10:04:05\x00"...)
	tiff = append(tiff, offset...)
	seg := append([]byte("Exif\x00\x00"), tiff...)
	out := append([]byte{0xFF, 0xD8, 0xFF, 0xE1}, binary.BigEndian.AppendUint16(nil, uint16(len(seg)+2))...)
	return append(append(out, seg...), img.Bytes()[2:]...)
}

func TestStripKeepsOnlyTheOrientation(t *testing.T) {
	for order, bo := range map[string]byteOrder{"II": binary.LittleEndian, "MM": binary.BigEndian} {
		raw := photo(t, bo, order, "+07:00\x00")
		e := ReadExif(raw)
		if e.Orientation != 6 || e.Taken != "2026:11:28 10:04:05" || e.Offset != "+07:00" {
			t.Fatalf("%s: read %+v", order, e)
		}
		if at, ok := e.Time(time.UTC); !ok || !at.Equal(time.Date(2026, 11, 28, 3, 4, 5, 0, time.UTC)) {
			t.Fatalf("%s: taken %v %v", order, at, ok)
		}
		out, err := Strip(raw, "image/jpeg")
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(out, []byte("SecretPhone")) || bytes.Contains(out, []byte("2026:11")) {
			t.Fatalf("%s: metadata survived", order)
		}
		if got := ReadExif(out); got != (Exif{Orientation: 6}) {
			t.Fatalf("%s: after stripping %+v", order, got)
		}
		if _, err := jpeg.Decode(bytes.NewReader(out)); err != nil {
			t.Fatalf("%s: no longer a JPEG: %v", order, err)
		}
	}
}

func TestExifTimeWithoutAZoneIsReadInTheGivenOne(t *testing.T) {
	at, ok := ReadExif(photo(t, binary.BigEndian, "MM", "")).Time(time.FixedZone("x", 9*3600))
	if !ok || !at.Equal(time.Date(2026, 11, 28, 1, 4, 5, 0, time.UTC)) {
		t.Fatalf("%v %v", at, ok)
	}
	if _, ok := (Exif{}).Time(time.UTC); ok {
		t.Fatal("a photo without a time has one")
	}
}

func FuzzReadExif(f *testing.F) {
	f.Add([]byte{0xFF, 0xD8, 0xFF, 0xE1, 0, 16, 'E', 'x', 'i', 'f', 0, 0, 'I', 'I', 42, 0, 0xFF, 0xFF, 0xFF, 0xFF})
	f.Fuzz(func(_ *testing.T, b []byte) {
		ReadExif(b)
		_, _ = Strip(b, "image/jpeg")
	})
}
