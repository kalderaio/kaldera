package segments

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"testing"
)

func TestShrinkKeepsAspectAndAverages(t *testing.T) {
	src := image.NewRGBA(image.Rect(0, 0, 1280, 720))
	for x := 0; x < 1280; x++ {
		for y := 0; y < 720; y++ {
			if x%2 == 0 {
				src.SetRGBA(x, y, color.RGBA{255, 255, 255, 255})
			} else {
				src.SetRGBA(x, y, color.RGBA{0, 0, 0, 255})
			}
		}
	}
	out := Shrink(src, 480)
	if b := out.Bounds(); b.Dx() != 480 || b.Dy() != 270 {
		t.Fatalf("size %v", b)
	}
	if r, _, _, _ := out.At(10, 10).RGBA(); r>>8 < 60 || r>>8 > 200 {
		t.Fatalf("stripes were not averaged: %d", r>>8)
	}
	small := image.NewRGBA(image.Rect(0, 0, 100, 50))
	if Shrink(small, 480) != image.Image(small) {
		t.Fatal("a small image was scaled up")
	}
}

func TestThumbnailIsMadeOnceAndKept(t *testing.T) {
	st := DirStore{Dir: t.TempDir()}
	var b bytes.Buffer
	_ = jpeg.Encode(&b, image.NewRGBA(image.Rect(0, 0, 960, 540)), nil)
	ctx := context.Background()
	key := "segments/XX_ST01_CM_Y_I_V/2026/333/abc"
	if err := st.Put(ctx, key, bytes.NewReader(b.Bytes()), int64(b.Len()), "image/jpeg"); err != nil {
		t.Fatal(err)
	}
	thumb, err := Thumbnail(ctx, st, key)
	if err != nil {
		t.Fatal(err)
	}
	img, err := jpeg.Decode(bytes.NewReader(thumb))
	if err != nil || img.Bounds().Dx() != ThumbWidth {
		t.Fatalf("preview: %v %v", err, img)
	}
	if has, _ := st.Has(ctx, ThumbKey(key)); !has {
		t.Fatal("preview was not kept")
	}
	if _, err := Thumbnail(ctx, st, "segments/missing"); err == nil {
		t.Fatal("made a preview of nothing")
	}
}
