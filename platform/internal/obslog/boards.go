package obslog

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

const (
	maxBoardLanes  = 16
	maxBoardSeries = 8
	maxBoardNotes  = 100
	maxBoardList   = 1000
	maxBoardDays   = 366
)

// Board is a saved composition of series on one time axis, or a template that starts new ones at any volcano. The
// measurements are never copied into it: whoever opens it reads them from the services that own them.
type Board struct {
	ID          string    `json:"id"`
	Kind        string    `json:"kind"`
	Title       string    `json:"title"`
	Description string    `json:"description"`
	Volcano     string    `json:"volcano"`
	Shared      bool      `json:"shared"`
	Spec        BoardSpec `json:"spec"`
	Version     int       `json:"version"`
	CreatedAt   time.Time `json:"created_at"`
	CreatedBy   string    `json:"created_by"`
	UpdatedAt   time.Time `json:"updated_at"`
	UpdatedBy   string    `json:"updated_by"`
}

type BoardSpec struct {
	Range   BoardRange    `json:"range"`
	Step    string        `json:"step"`
	Marks   []string      `json:"marks"`
	Lanes   []BoardLane   `json:"lanes"`
	Pair    *BoardPair    `json:"pair"`
	Compare *BoardCompare `json:"compare"`
	Notes   []BoardNote   `json:"notes"`
}

type BoardRange struct {
	Kind string     `json:"kind"`
	Days int        `json:"days,omitempty"`
	From *time.Time `json:"from,omitempty"`
	To   *time.Time `json:"to,omitempty"`
}

type BoardLane struct {
	ID     string        `json:"id"`
	Height string        `json:"height"`
	Scale  string        `json:"scale"`
	Series []BoardSeries `json:"series"`
}

// BoardSeries names a measurement by its source. Slot is the target's place among the source's targets, which a
// template uses to find the matching station of another volcano.
type BoardSeries struct {
	ID        string `json:"id"`
	Source    string `json:"source"`
	Target    string `json:"target"`
	Slot      int    `json:"slot"`
	Style     string `json:"style"`
	Transform string `json:"transform"`
	Color     int    `json:"color"`
	Shift     int    `json:"shift"`
}

type BoardPair struct {
	A   string `json:"a"`
	B   string `json:"b"`
	Lag int    `json:"lag"`
}

type BoardCompare struct {
	From  time.Time `json:"from"`
	Label string    `json:"label"`
}

type BoardNote struct {
	ID   string    `json:"id"`
	From time.Time `json:"from"`
	To   time.Time `json:"to"`
	Text string    `json:"text"`
	By   string    `json:"by"`
}

type boardOut struct {
	*Board
	CanEdit bool `json:"can_edit"`
}

func (b boardOut) MarshalJSON() ([]byte, error) {
	type plain Board
	return named(nameOf("board", b.ID), struct {
		*plain
		CanEdit bool `json:"can_edit"`
	}{(*plain)(b.Board), b.CanEdit})
}

var (
	boardID     = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)
	boardSource = regexp.MustCompile(`^[a-z][a-z0-9_]{1,39}$`)

	boardSteps      = []string{"auto", "hour", "day", "week"}
	boardMarks      = []string{"levels", "eruptions", "observations", "maintenance"}
	boardHeights    = []string{"small", "medium", "large"}
	boardScales     = []string{"value", "log", "common"}
	boardStyles     = []string{"bars", "line", "dots"}
	boardTransforms = []string{"none", "cumulative", "change", "smooth"}
)

func (s *Service) boardRoutes(mux *http.ServeMux) {
	const (
		read  = "obslog.boards.read"
		write = "obslog.boards.write"
	)
	s.handle(mux, "GET /v1/boards", read, func(c *call) {
		volcano := c.R.URL.Query().Get("volcano")
		manages := c.managesBoards()
		out := []boardOut{}
		c.read(func(t tx) {
			var all []*Board
			t.List(kBoards, docstore.Query{Limit: maxBoardList}, &all)
			for _, b := range all {
				if c.seesBoard(b) && (volcano == "" || b.Kind == "template" || b.Volcano == volcano) {
					out = append(out, boardOut{b, c.editsBoard(b, manages)})
				}
			}
		})
		c.Reply(200, map[string]any{"boards": out})
	})
	s.handle(mux, "GET /v1/boards/{id}", read, func(c *call) {
		manages := c.managesBoards()
		c.read(func(t tx) {
			b := c.mustBoard(t)
			c.Reply(200, boardOut{b, c.editsBoard(b, manages)})
		})
	})
	s.handle(mux, "POST /v1/boards", write, func(c *call) {
		b := c.boardBody()
		b.ID, b.Version = api.NewID("board"), 1
		b.CreatedAt, b.CreatedBy = c.Now, c.Actor
		b.UpdatedAt, b.UpdatedBy = c.Now, c.Actor
		c.signNotes(b, nil)
		c.write(func(t tx) { t.Put(kBoards, b.ID, b) })
		c.Audit("create board", nameOf("board", b.ID), "kind", b.Kind, "shared", b.Shared)
		c.Reply(201, boardOut{b, true})
	})
	s.handle(mux, "PUT /v1/boards/{id}", write, func(c *call) {
		b := c.boardBody()
		manages := c.managesBoards()
		c.write(func(t tx) {
			old := c.mustBoard(t)
			if !c.editsBoard(old, manages) {
				api.Refuse(apierr.ObslogBoardNotYours, "only its owner or a reviewer changes this board: save a copy instead")
			}
			if b.Version != old.Version {
				api.Refuse(apierr.EditConflict, "the board changed since you opened it (version %d)", old.Version)
			}
			if b.Kind != old.Kind || b.Volcano != old.Volcano {
				api.BadField("kind", "a board keeps its kind and volcano: save a copy instead")
			}
			if !b.Shared && old.CreatedBy != c.Actor {
				api.Refuse(apierr.ObslogBoardNotYours, "only its owner makes a board private")
			}
			b.ID, b.Version = old.ID, old.Version+1
			b.CreatedAt, b.CreatedBy = old.CreatedAt, old.CreatedBy
			b.UpdatedAt, b.UpdatedBy = c.Now, c.Actor
			c.signNotes(b, old)
			t.Put(kBoards, b.ID, b)
		})
		c.Audit("update board", nameOf("board", b.ID), "version", b.Version, "shared", b.Shared)
		c.Reply(200, boardOut{b, true})
	})
	s.handle(mux, "DELETE /v1/boards/{id}", write, func(c *call) {
		manages := c.managesBoards()
		c.write(func(t tx) {
			b := c.mustBoard(t)
			if !c.editsBoard(b, manages) {
				api.Refuse(apierr.ObslogBoardNotYours, "only its owner or a reviewer deletes this board")
			}
			t.Del(kBoards, b.ID)
		})
		c.Audit("delete board", nameOf("board", c.Path("id")))
		c.Reply(204, nil)
	})
}

func (c *call) seesBoard(b *Board) bool { return b.Shared || b.CreatedBy == c.Actor }

func (c *call) editsBoard(b *Board, manages bool) bool {
	return b.CreatedBy == c.Actor || (b.Shared && manages)
}

// managesBoards tells whether the caller may change shared boards of others.
func (c *call) managesBoards() bool {
	return c.Can("obslog.boards.manage")
}

// mustBoard answers 404 for somebody else's private board too, so its existence is not told.
func (c *call) mustBoard(t tx) *Board {
	var b Board
	if !t.Get(kBoards, c.Path("id"), &b) || !c.seesBoard(&b) {
		api.NotFound("board", c.Path("id"))
	}
	return &b
}

// signNotes keeps who wrote each note: a note whose words did not change stays its author's.
func (c *call) signNotes(b, old *Board) {
	was := map[string]BoardNote{}
	if old != nil {
		for _, n := range old.Spec.Notes {
			was[n.ID] = n
		}
	}
	for i := range b.Spec.Notes {
		n := &b.Spec.Notes[i]
		if o, ok := was[n.ID]; ok && o.Text == n.Text {
			n.By = o.By
		} else {
			n.By = c.Actor
		}
	}
}

func (c *call) boardBody() *Board {
	raw, _ := json.Marshal(c.Object(false))
	var b Board
	if err := json.NewDecoder(bytes.NewReader(raw)).Decode(&b); err != nil {
		api.Bad("the board has a field of the wrong type")
	}
	b.Title, b.Description = strings.TrimSpace(b.Title), strings.TrimSpace(b.Description)
	if b.Title == "" || utf8Len(b.Title) > 120 {
		api.BadField("title", "title is required, at most 120 characters")
	}
	if utf8Len(b.Description) > 1000 {
		api.BadField("description", "description is at most 1000 characters")
	}
	switch b.Kind {
	case "board":
		if b.Volcano == "" || len(b.Volcano) > 100 {
			api.Required("volcano")
		}
	case "template":
		if b.Volcano != "" || len(b.Spec.Notes) > 0 || b.Spec.Compare != nil || b.Spec.Range.Kind != "last" {
			api.Bad("a template belongs to no volcano: it has no notes, compared period or fixed dates")
		}
	default:
		api.BadField("kind", "kind must be board or template")
	}
	checkBoard(&b.Spec)
	return &b
}

func oneOf(what, v string, values []string) {
	if !slices.Contains(values, v) {
		api.BadField(what, "%s must be one of %s", what, strings.Join(values, ", "))
	}
}

func checkBoard(s *BoardSpec) {
	switch r := &s.Range; r.Kind {
	case "last":
		if r.Days < 1 || r.Days > maxBoardDays {
			api.BadField("range.days", "range.days must be from 1 to %d", maxBoardDays)
		}
		r.From, r.To = nil, nil
	case "fixed":
		if r.From == nil || r.To == nil || !r.From.Before(*r.To) || r.To.Sub(*r.From) > (maxBoardDays+1)*24*time.Hour {
			api.BadField("range.from", "range.from must be before range.to, at most %d days apart", maxBoardDays)
		}
		r.Days = 0
	default:
		api.BadField("range.kind", "range.kind must be last or fixed")
	}
	oneOf("step", s.Step, boardSteps)
	if s.Marks == nil {
		s.Marks = []string{}
	}
	for _, m := range s.Marks {
		oneOf("marks", m, boardMarks)
	}
	if len(s.Lanes) > maxBoardLanes {
		api.BadField("lanes", "a board has at most %d lanes", maxBoardLanes)
	}
	if s.Lanes == nil {
		s.Lanes = []BoardLane{}
	}
	ids := map[string]bool{}
	id := func(what, v string) {
		if !boardID.MatchString(v) || ids[what+v] {
			api.Bad("every %s needs an id of its own", what)
		}
		ids[what+v] = true
	}
	for i := range s.Lanes {
		l := &s.Lanes[i]
		id("lane", l.ID)
		oneOf("height", l.Height, boardHeights)
		oneOf("scale", l.Scale, boardScales)
		if len(l.Series) == 0 || len(l.Series) > maxBoardSeries {
			api.BadField("lanes", "a lane has from 1 to %d series", maxBoardSeries)
		}
		for _, x := range l.Series {
			id("series", x.ID)
			oneOf("style", x.Style, boardStyles)
			oneOf("transform", x.Transform, boardTransforms)
			if !boardSource.MatchString(x.Source) || len(x.Target) > 200 {
				api.BadField("lanes", "series %s has no valid source", x.ID)
			}
			if x.Color < 1 || x.Color > 8 || x.Slot < 0 || x.Slot > 1000 || x.Shift < -maxBoardDays || x.Shift > maxBoardDays {
				api.BadField("lanes", "series %s has a color, slot or shift out of range", x.ID)
			}
		}
	}
	if p := s.Pair; p != nil {
		if p.A == p.B || !ids["series"+p.A] || !ids["series"+p.B] || p.Lag < -maxBoardDays || p.Lag > maxBoardDays {
			api.BadField("pair", "pair must name two series of the board")
		}
	}
	if c := s.Compare; c != nil && (c.From.IsZero() || utf8Len(c.Label) > 120) {
		api.BadField("compare", "compare needs a start, and a label of at most 120 characters")
	}
	if len(s.Notes) > maxBoardNotes {
		api.BadField("notes", "a board has at most %d notes", maxBoardNotes)
	}
	if s.Notes == nil {
		s.Notes = []BoardNote{}
	}
	for i := range s.Notes {
		n := &s.Notes[i]
		id("note", n.ID)
		n.Text = strings.TrimSpace(n.Text)
		if n.Text == "" || utf8Len(n.Text) > 1000 || n.From.IsZero() || n.To.Before(n.From) {
			api.BadField("notes", "a note needs a time span and from 1 to 1000 characters of text")
		}
	}
}

func boardIndex(v any) map[string]string {
	b := v.(*Board)
	return map[string]string{"volcano": b.Volcano, "kind": b.Kind, "sort_at": fmt.Sprintf("%s %s", docstore.Stamp(b.UpdatedAt), b.ID)}
}
