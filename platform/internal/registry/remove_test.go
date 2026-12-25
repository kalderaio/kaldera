package registry

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRemoveAttachment(t *testing.T) {
	srv, store := newServer(t)
	code, raw, _ := do(t, srv, "POST", "/v1/attachments?object_type=asset&object_id=ast-srv-01&kind=photo&filename=rack.jpg",
		tokAdmin, bytes.NewReader(jpegWithExif()), "image/jpeg")
	if code != http.StatusCreated {
		t.Fatalf("upload: %d %s", code, raw)
	}
	var att struct {
		ID     string `json:"id"`
		SHA256 string `json:"sha256"`
	}
	_ = json.Unmarshal(raw, &att)
	blob := filepath.Join(filepath.Dir(store.backend.(*FileBackend).Path), "blobs", att.SHA256)
	if _, err := os.Stat(blob); err != nil {
		t.Fatalf("content not stored: %v", err)
	}

	if code, _, _ := do(t, srv, "DELETE", "/v1/attachments/"+att.ID, tokViewer, strings.NewReader(`{"reason":"x"}`), "application/json"); code != http.StatusForbidden {
		t.Fatalf("viewer removed a file: %d", code)
	}
	if code, raw, _ := do(t, srv, "DELETE", "/v1/attachments/"+att.ID, tokAdmin, strings.NewReader(`{}`), "application/json"); code != http.StatusBadRequest || !strings.Contains(string(raw), "why") {
		t.Fatalf("removal without a reason: %d %s", code, raw)
	}
	if code, raw, _ := do(t, srv, "DELETE", "/v1/attachments/"+att.ID, tokAdmin, strings.NewReader(`{"reason":"wrong rack"}`), "application/json"); code != http.StatusNoContent {
		t.Fatalf("remove: %d %s", code, raw)
	}
	if code, _, _ := do(t, srv, "GET", "/v1/attachments/"+att.ID+"/content", tokAdmin, nil, ""); code != http.StatusNotFound {
		t.Fatalf("removed file still downloads: %d", code)
	}
	if _, err := os.Stat(blob); !os.IsNotExist(err) {
		t.Fatalf("content not erased: %v", err)
	}
	doc, _ := store.Snapshot()
	last := doc.Events[len(doc.Events)-1]
	if last.Kind != "attachment_removed" || last.Detail != "wrong rack" || last.ObjectID != "ast-srv-01" || !strings.Contains(last.Summary, "rack.jpg") {
		t.Fatalf("removal not logged: %+v", last)
	}
	if code, _, _ := do(t, srv, "DELETE", "/v1/attachments/"+att.ID, tokAdmin, strings.NewReader(`{"reason":"again"}`), "application/json"); code != http.StatusNotFound {
		t.Fatalf("second removal: %d", code)
	}
}

func TestRemoveAttachmentKeepsSharedContent(t *testing.T) {
	srv, store := newServer(t)
	var ids []string
	var sha string
	for _, obj := range []string{"ast-srv-01", "ast-radio-01"} {
		_, raw, _ := do(t, srv, "POST", "/v1/attachments?object_type=asset&object_id="+obj+"&kind=photo&filename=same.jpg", tokAdmin, bytes.NewReader(jpegWithExif()), "image/jpeg")
		var att struct{ ID, SHA256 string }
		_ = json.Unmarshal(raw, &att)
		ids, sha = append(ids, att.ID), att.SHA256
	}
	if err := store.RemoveAttachment("admin", ids[0], "duplicate"); err != nil {
		t.Fatal(err)
	}
	if code, _, _ := do(t, srv, "GET", "/v1/attachments/"+ids[1]+"/content", tokAdmin, nil, ""); code != http.StatusOK {
		t.Fatalf("the other attachment lost its content (%s): %d", sha, code)
	}
}

func TestDeleteAsset(t *testing.T) {
	srv, store := newServer(t)
	// Installed, with a history: refused, decommission instead.
	if code, raw, _ := do(t, srv, "DELETE", "/v1/assets/ast-srv-01", tokAdmin, strings.NewReader(`{"reason":"x"}`), "application/json"); code != http.StatusBadRequest || !strings.Contains(string(raw), "ecommission") {
		t.Fatalf("installed asset: %d %s", code, raw)
	}
	// Registered by mistake: in stock, nothing recorded.
	code, raw, _ := do(t, srv, "POST", "/v1/assets", tokAdmin, strings.NewReader(`{"kind":"seismometer","model":"Typo 3000","store":"rack B"}`), "application/json")
	if code != http.StatusCreated && code != http.StatusOK {
		t.Fatalf("create: %d %s", code, raw)
	}
	var a struct{ ID string }
	_ = json.Unmarshal(raw, &a)
	if code, raw, _ := do(t, srv, "DELETE", "/v1/assets/"+a.ID, tokAdmin, strings.NewReader(`{"reason":"registered twice"}`), "application/json"); code != http.StatusNoContent {
		t.Fatalf("delete: %d %s", code, raw)
	}
	doc, _ := store.Snapshot()
	if findAsset(doc, a.ID) != nil {
		t.Fatal("asset still there")
	}
	if last := doc.Events[len(doc.Events)-1]; last.Kind != "deleted" || last.Detail != "registered twice" {
		t.Fatalf("deletion not logged: %+v", last)
	}
}

func TestHiddenAssetHidesItsFiles(t *testing.T) {
	srv, _ := newServer(t)
	_, raw, _ := do(t, srv, "POST", "/v1/attachments?object_type=asset&object_id=ast-tilt-st01&kind=photo&filename=tilt.jpg", tokAdmin, bytes.NewReader(jpegWithExif()), "image/jpeg")
	var att struct{ ID string }
	_ = json.Unmarshal(raw, &att)
	if att.ID == "" {
		t.Fatalf("upload: %s", raw)
	}
	// The other network's viewer cannot see site-st01, so neither the asset there nor its file and log entries.
	code, raw, _ := do(t, srv, "GET", "/v1/network", tokOther, nil, "")
	if code != http.StatusOK {
		t.Fatalf("network: %d", code)
	}
	if strings.Contains(string(raw), "ast-tilt-st01") || strings.Contains(string(raw), att.ID) {
		t.Fatal("a hidden asset's file or log entry is visible")
	}
	if code, _, _ := do(t, srv, "GET", "/v1/attachments/"+att.ID, tokOther, nil, ""); code != http.StatusNotFound {
		t.Fatalf("hidden asset's file metadata: %d", code)
	}
}
