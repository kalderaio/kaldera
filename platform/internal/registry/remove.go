package registry

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// Removing records. The change log is append-only and hash-chained, so a removal is itself a logged change: who,
// when and why stay on record after the thing itself is gone.

// RemoveAttachment takes a photo, video or file off its object, with a reason. Its content is erased when no other
// attachment holds the same bytes. A file that a dataset cites is refused: the dataset would lose its evidence.
// Log entries that cited it keep the id, and show it as removed.
func (s *Store) RemoveAttachment(actor, id, reason string) error {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		return bad("say why the file is removed")
	}
	cur, err := s.Attachment(id)
	if err != nil {
		return err
	}
	orphaned := false
	_, err = s.mutate(actor, cur.ObjectType, cur.ObjectID, "attachment_removed", reason, func(d *wire.NetworkDocument) (string, error) {
		i := -1
		for j, a := range d.Attachments {
			if a.ID == id {
				i = j
				break
			}
		}
		if i < 0 {
			return "", ErrNotFound
		}
		at := d.Attachments[i]
		for _, ds := range d.Datasets {
			for _, aid := range ds.AttachmentIDs {
				if aid == id {
					return "", bad("%s is part of the dataset %q; it cannot be removed on its own", at.Filename, ds.Title)
				}
			}
		}
		d.Attachments = append(d.Attachments[:i], d.Attachments[i+1:]...)
		orphaned = true
		for _, a := range d.Attachments {
			if a.SHA256 == at.SHA256 {
				orphaned = false
			}
		}
		return fmt.Sprintf("%s removed: %s", capitalise(at.Kind), at.Filename), nil
	})
	if err != nil {
		return err
	}
	if orphaned {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		defer cancel()
		// The record is already gone; content left behind is unreachable, so a failure here is logged, not returned.
		if err := s.blobs.Delete(ctx, cur.SHA256); err != nil {
			slog.Warn("registry: removed attachment's content was not erased", "attachment", id, "err", err)
		}
	}
	return nil
}

// DeleteAsset removes an asset registered by mistake: still in stock, never moved, with no log entries or files.
// Any other asset has a history worth keeping, and is decommissioned instead.
func (s *Store) DeleteAsset(actor, id, reason string) error {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		return bad("say why the asset is deleted")
	}
	_, err := s.mutate(actor, "asset", id, "deleted", reason, func(d *wire.NetworkDocument) (string, error) {
		i := -1
		for j := range d.Assets {
			if d.Assets[j].ID == id {
				i = j
				break
			}
		}
		if i < 0 {
			return "", ErrNotFound
		}
		a := d.Assets[i]
		if a.Lifecycle != "in_stock" {
			return "", bad("%s is %s; only an asset still in stock can be deleted. Decommission it instead", a.AssetTag, a.Lifecycle)
		}
		for _, e := range d.Events {
			if e.ObjectType == "asset" && e.ObjectID == id && e.Kind != "created" {
				return "", bad("%s has a history (%s); decommission it instead", a.AssetTag, e.Summary)
			}
		}
		for _, q := range d.Acquisitions {
			if q.HostAssetID == id {
				return "", bad("%s is the computer of acquisition %s; decommission it instead", a.AssetTag, q.DisplayName)
			}
		}
		for _, at := range d.Attachments {
			if at.ObjectType == "asset" && at.ObjectID == id {
				return "", bad("%s has files; remove them first, or decommission it", a.AssetTag)
			}
		}
		d.Assets = append(d.Assets[:i], d.Assets[i+1:]...)
		return fmt.Sprintf("Asset deleted: %s (%s)", a.AssetTag, a.Model), nil
	})
	return err
}
