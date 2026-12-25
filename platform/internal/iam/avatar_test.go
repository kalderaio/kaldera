package iam

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"strings"
	"testing"
)

func picture(w, h int, enc string) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{uint8(x), uint8(y), 128, 255})
		}
	}
	var b bytes.Buffer
	if enc == "png" {
		png.Encode(&b, img)
	} else {
		jpeg.Encode(&b, img, nil)
	}
	return b.Bytes()
}

func TestNormaliseAvatarCropsScalesAndReencodes(t *testing.T) {
	for _, tc := range []struct {
		w, h int
		enc  string
	}{{800, 600, "png"}, {120, 300, "jpeg"}} {
		out, err := NormaliseAvatar(picture(tc.w, tc.h, tc.enc))
		if err != nil {
			t.Fatal(err)
		}
		cfg, format, err := image.DecodeConfig(bytes.NewReader(out))
		if err != nil || format != "jpeg" || cfg.Width != AvatarSize || cfg.Height != AvatarSize {
			t.Errorf("%dx%d %s: %s %dx%d %v", tc.w, tc.h, tc.enc, format, cfg.Width, cfg.Height, err)
		}
		// Re-encoded from pixels: no APP1 (Exif) segment can survive.
		if bytes.Contains(out, []byte("Exif")) {
			t.Error("metadata kept")
		}
	}
	if _, err := NormaliseAvatar([]byte("GIF89a not a jpeg")); err != ErrAvatarFormat {
		t.Errorf("gif: %v", err)
	}
	if _, err := NormaliseAvatar(make([]byte, AvatarMaxBytes+1)); err != ErrAvatarLarge {
		t.Errorf("too big: %v", err)
	}
}

func TestAvatarStoredReadAndRemoved(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()
	if err := e.svc.SetAvatar(ctx, "admin@x.test", "admin@x.test", picture(300, 300, "png")); err != nil {
		t.Fatal(err)
	}
	img, _, err := e.svc.Avatar(ctx, "ADMIN@x.test")
	if err != nil || len(img) == 0 {
		t.Fatalf("read: %v", err)
	}
	users, _ := e.svc.ListUsers(ctx, 0)
	for _, u := range users {
		if u.Email == "admin@x.test" && u.AvatarVersion == 0 {
			t.Error("user list has no avatar version")
		}
	}
	if err := e.svc.SetAvatar(ctx, "x", "nobody@x.test", picture(10, 10, "png")); err != ErrNotFound {
		t.Errorf("unknown user: %v", err)
	}
	if err := e.svc.RemoveAvatar(ctx, "admin@x.test", "admin@x.test"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := e.svc.Avatar(ctx, "admin@x.test"); err != ErrNoAvatar {
		t.Errorf("after removing: %v", err)
	}
}

func TestAvatarsAreForPeopleOnly(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()
	if err := e.svc.SetAvatar(ctx, "admin@x.test", "admin@x.test", picture(64, 64, "png")); err != nil {
		t.Fatal(err)
	}
	if code, _ := e.do("GET", "/v1/users/admin@x.test/avatar", e.viewr, nil); code != 200 {
		t.Errorf("a colleague could not see it: %d", code)
	}
	svc, _, err := e.svc.IssueServiceToken(ctx, "user:admin@x.test", "service", "partner", 3600e9)
	if err != nil {
		t.Fatal(err)
	}
	if code, _ := e.do("GET", "/v1/users/admin@x.test/avatar", svc, nil); code != 403 {
		t.Errorf("a service token saw a staff photo: %d", code)
	}
	const ask = "/v1/avatars?email=Admin@x.test&email=nobody@x.test"
	if code, got := e.do("GET", ask, e.viewr, nil); code != 200 || len(got["versions"].(map[string]any)) != 1 || got["versions"].(map[string]any)["admin@x.test"] == nil {
		t.Errorf("versions: %d %v", code, got)
	}
	if code, _ := e.do("GET", ask, svc, nil); code != 403 {
		t.Errorf("a service token read who has a picture: %d", code)
	}
	if code, _ := e.do("GET", "/v1/avatars", e.viewr, nil); code != 400 {
		t.Errorf("no email given: %d", code)
	}
	if code, _ := e.do("GET", "/v1/avatars?"+strings.Repeat("email=a@x.test&", MaxAvatarVersions+1), e.viewr, nil); code != 400 {
		t.Errorf("too many emails: %d", code)
	}
	if code, _ := e.do("DELETE", "/v1/users/admin@x.test/avatar", e.viewr, nil); code != 403 {
		t.Errorf("a non-admin removed someone's picture: %d", code)
	}
	if code, _ := e.do("PATCH", "/v1/me", e.viewr, map[string]string{"display_name": "Viewer Person"}); code != 204 {
		t.Errorf("rename: %d", code)
	}
	if _, me := e.do("GET", "/v1/me", e.admin, nil); me["avatar_version"] == nil {
		t.Errorf("me has no avatar version: %v", me)
	}
}

func TestFavoriteAppsFollowThePerson(t *testing.T) {
	e := newSettingsEnv(t)
	if code, me := e.do("GET", "/v1/me", e.viewr, nil); code != 200 || len(me["favorite_apps"].([]any)) != 0 {
		t.Fatalf("no favourites yet: %d %v", code, me["favorite_apps"])
	}
	code, got := e.do("PUT", "/v1/me/favorites", e.viewr, map[string]any{"apps": []string{"picker", "planner", "picker", "live"}})
	if code != 200 || fmt.Sprint(got["apps"]) != "[picker planner live]" {
		t.Fatalf("set: %d %v", code, got)
	}
	if _, me := e.do("GET", "/v1/me", e.viewr, nil); fmt.Sprint(me["favorite_apps"]) != "[picker planner live]" {
		t.Fatalf("read back: %v", me["favorite_apps"])
	}
	if _, me := e.do("GET", "/v1/me", e.admin, nil); len(me["favorite_apps"].([]any)) != 0 {
		t.Fatalf("another person's favourites leaked: %v", me["favorite_apps"])
	}
	if code, _ := e.do("PUT", "/v1/me/favorites", e.viewr, map[string]any{"apps": []string{"../etc"}}); code != 400 {
		t.Fatalf("invalid id accepted: %d", code)
	}
	many := make([]string, MaxFavoriteApps+1)
	for i := range many {
		many[i] = fmt.Sprintf("app-%d", i)
	}
	if code, _ := e.do("PUT", "/v1/me/favorites", e.viewr, map[string]any{"apps": many}); code != 400 {
		t.Fatalf("too many accepted: %d", code)
	}
	if code, got := e.do("PUT", "/v1/me/favorites", e.viewr, map[string]any{"apps": []string{}}); code != 200 || len(got["apps"].([]any)) != 0 {
		t.Fatalf("clear: %d %v", code, got)
	}
}
