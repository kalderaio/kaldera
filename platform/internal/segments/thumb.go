package segments

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	_ "image/png" // camera stills may be PNG
	"io"
)

const ThumbWidth = 480

var ImageFormats = map[string]bool{"jpeg": true, "png": true}

// thumbSlots bounds concurrent decodes so opening a gallery does not take every core.
var thumbSlots = make(chan struct{}, 4)

// ThumbKey: previews are a cache, remade if lost.
func ThumbKey(key string) string { return "thumbs/" + key }

func Thumbnail(ctx context.Context, st Store, key string) ([]byte, error) {
	tk := ThumbKey(key)
	if rc, err := st.Open(ctx, tk); err == nil {
		defer rc.Close()
		return io.ReadAll(rc)
	}
	select {
	case thumbSlots <- struct{}{}:
		defer func() { <-thumbSlots }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	rc, err := st.Open(ctx, key)
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	src, _, err := image.Decode(io.LimitReader(rc, MaxBytes))
	if err != nil {
		return nil, err
	}
	var b bytes.Buffer
	if err := jpeg.Encode(&b, Shrink(src, ThumbWidth), &jpeg.Options{Quality: 75}); err != nil {
		return nil, err
	}
	// A preview that cannot be cached is still served.
	_ = st.Put(ctx, tk, bytes.NewReader(b.Bytes()), int64(b.Len()), "image/jpeg")
	return b.Bytes(), nil
}

// Shrink never scales up; it box-averages the source pixels.
func Shrink(src image.Image, width int) image.Image {
	sb := src.Bounds()
	if sb.Dx() <= width || sb.Dx() == 0 {
		return src
	}
	height := max(1, sb.Dy()*width/sb.Dx())
	dst := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		y0, y1 := sb.Min.Y+y*sb.Dy()/height, sb.Min.Y+(y+1)*sb.Dy()/height
		for x := 0; x < width; x++ {
			x0, x1 := sb.Min.X+x*sb.Dx()/width, sb.Min.X+(x+1)*sb.Dx()/width
			var r, g, bl, n uint64
			for sy := y0; sy < max(y1, y0+1); sy++ {
				for sx := x0; sx < max(x1, x0+1); sx++ {
					cr, cg, cb, _ := src.At(sx, sy).RGBA()
					r, g, bl, n = r+uint64(cr), g+uint64(cg), bl+uint64(cb), n+1
				}
			}
			dst.SetRGBA(x, y, color.RGBA{uint8(r / n >> 8), uint8(g / n >> 8), uint8(bl / n >> 8), 255})
		}
	}
	return dst
}

var ErrNotImage = errors.New("segments: not an image")
