package obslog

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
)

// Block is one piece of a report template, and of the report made from it.
type Block struct {
	ID   string `json:"id"`
	Type string `json:"type"`
	// Text is a heading, a paragraph, a caption or a signatory's name. {codes} in it stand for the document's values;
	// plainText lists its marks.
	Text string `json:"text"`
	// Fill is how a text starts in each report: standard (the template's words), confirm (the last signed report's
	// words, which someone must confirm) or write (empty).
	Fill string `json:"fill,omitempty"`
	Hint string `json:"hint,omitempty"`
	// Show is what a table or chart shows, title on the heading that names the report, or sub on a smaller heading; Days its span, 0 for the report's period; Lines the measured lines.
	Show  string   `json:"show,omitempty"`
	Days  int      `json:"days,omitempty"`
	Lines []string `json:"lines,omitempty"`
	// Width is a picture's, in per cent of the page's text; 0 is its own size.
	Width int `json:"width,omitempty"`

	Picture   string `json:"picture,omitempty"`
	Confirmed bool   `json:"confirmed,omitempty"`
	Skipped   bool   `json:"skipped,omitempty"`
	// Added marks a block that a person added to this report, which the template does not have.
	Added bool `json:"added,omitempty"`
}

type Letterhead struct {
	Logo  string   `json:"logo"`
	Lines []string `json:"lines"`
}

// Layout is what a template and a report's document share.
type Layout struct {
	Title      string     `json:"title"`
	Language   string     `json:"language"`
	Letterhead Letterhead `json:"letterhead"`
	Footer     string     `json:"footer"`
	Blocks     []Block    `json:"blocks"`
}

// Template is how one volcano's reports of the named kinds are laid out.
type Template struct {
	Volcano string   `json:"volcano"`
	Kinds   []string `json:"kinds"`
	Layout
	Version   int       `json:"version"`
	UpdatedAt time.Time `json:"updated_at"`
	UpdatedBy string    `json:"updated_by"`
}

// Document is a report laid out by its volcano's template, with the values and series it shows.
type Document struct {
	Layout
	TemplateVersion int               `json:"template_version"`
	Values          map[string]string `json:"values"`
	Trend           *Trend            `json:"trend"`
	Lines           []LineSeries      `json:"lines"`
	// TypeNames are the event types' names in the document's language, by code.
	TypeNames map[string]string `json:"type_names"`
	// Previous is the count per event type in the period before.
	Previous map[string]int `json:"previous"`
}

type Trend struct {
	Days   []time.Time          `json:"days"`
	Counts map[string][]float64 `json:"counts"`
}

// LineSeries is a measured length: an EDM line or a GNSS baseline.
type LineSeries struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	// Kind is edm or gnss.
	Kind   string      `json:"kind"`
	T      []time.Time `json:"t"`
	Metres []float64   `json:"m"`
}

type Picture struct {
	ID   string    `json:"id"`
	Type string    `json:"type"`
	Data []byte    `json:"data"`
	By   string    `json:"by"`
	At   time.Time `json:"at"`
}

var (
	blockTypes   = []string{"letterhead", "heading", "text", "table", "chart", "picture", "signature", "page_break"}
	fills        = []string{"standard", "confirm", "write"}
	tableShows   = []string{"quakes", "flows", "rain", "lines"}
	headingShows = []string{"title", "sub"}
	chartShows   = []string{"quakes", "lines", "rain", "plume"}
	languages    = []string{"en", "id"}
	codePattern  = regexp.MustCompile(`\{([A-Za-z0-9_][A-Za-z0-9_.:-]*)\}`)
	idPattern    = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)
	hashPattern  = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

const (
	maxBlocks    = 80
	maxDocBlocks = 160
	maxBlockText = 8000
	maxTrendDays = 180
)

// fillText puts the values in place of their codes and names the codes that have none.
func fillText(text string, values map[string]string) (string, []string) {
	var missing []string
	out := codePattern.ReplaceAllStringFunc(text, func(m string) string {
		if v, ok := values[m[1:len(m)-1]]; ok {
			return v
		}
		missing = append(missing, m[1:len(m)-1])
		return m
	})
	return out, missing
}

func checkLayout(l *Layout) {
	if strings.TrimSpace(l.Title) == "" || utf8Len(l.Title) > 200 {
		api.BadField("title", "give the template a title of at most 200 characters")
	}
	if !slices.Contains(languages, l.Language) {
		api.BadField("language", "language must be one of %s", strings.Join(languages, ", "))
	}
	if utf8Len(l.Footer) > 300 || len(l.Letterhead.Lines) > 8 {
		api.BadField("footer", "the footer is limited to 300 characters and the letterhead to 8 lines")
	}
	for _, s := range l.Letterhead.Lines {
		if utf8Len(s) > 200 {
			api.BadField("letterhead", "a letterhead line is limited to 200 characters")
		}
	}
	if l.Letterhead.Logo != "" && !hashPattern.MatchString(l.Letterhead.Logo) {
		api.BadField("letterhead", "the logo must be an uploaded picture")
	}
	if len(l.Blocks) == 0 || len(l.Blocks) > maxBlocks {
		api.BadField("blocks", "a template has 1 to %d blocks", maxBlocks)
	}
	seen := map[string]bool{}
	for i := range l.Blocks {
		b := &l.Blocks[i]
		if !idPattern.MatchString(b.ID) || seen[b.ID] {
			api.BadField("blocks", "block %d needs an id of its own", i+1)
		}
		seen[b.ID] = true
		if !slices.Contains(blockTypes, b.Type) {
			api.BadField("blocks", "block %d: type must be one of %s", i+1, strings.Join(blockTypes, ", "))
		}
		b.Picture, b.Confirmed, b.Skipped, b.Added = "", false, false, false
		if b.Type == "text" && b.Fill == "standard" && strings.TrimSpace(b.Text) == "" {
			api.BadField("blocks", "block %d: standard text cannot be empty", i+1)
		}
		checkBlock(b, i+1)
	}
}

// checkBlock refuses what no template or report may hold.
func checkBlock(b *Block, n int) {
	if utf8Len(b.Text) > maxBlockText || utf8Len(b.Hint) > 500 {
		api.BadField("blocks", "block %d: the text is too long", n)
	}
	if b.Width != 0 && (b.Type != "picture" || b.Width < 10 || b.Width > 100) {
		api.BadField("blocks", "block %d: a picture's width is 10 to 100 per cent", n)
	}
	switch b.Type {
	case "text":
		if !slices.Contains(fills, b.Fill) {
			api.BadField("blocks", "block %d: fill must be one of %s", n, strings.Join(fills, ", "))
		}
	case "heading", "signature":
		if strings.TrimSpace(b.Text) == "" {
			api.BadField("blocks", "block %d: the text cannot be empty", n)
		}
		if b.Show != "" && (b.Type != "heading" || !slices.Contains(headingShows, b.Show)) {
			api.BadField("blocks", "block %d: show must be one of %s", n, strings.Join(headingShows, ", "))
		}
	case "table", "chart":
		shows := tableShows
		if b.Type == "chart" {
			shows = chartShows
		}
		if !slices.Contains(shows, b.Show) {
			api.BadField("blocks", "block %d: show must be one of %s", n, strings.Join(shows, ", "))
		}
		if b.Days < 0 || b.Days > maxTrendDays || len(b.Lines) > 12 {
			api.BadField("blocks", "block %d: at most %d days and 12 lines", n, maxTrendDays)
		}
	}
}

// newDocument lays a report out. carry is the last signed report's document, whose words the confirm texts start from.
func newDocument(tpl *Template, carry *Document) *Document {
	d := &Document{Layout: clone(tpl.Layout), TemplateVersion: tpl.Version}
	for i := range d.Blocks {
		b := &d.Blocks[i]
		switch b.Fill {
		case "write":
			b.Text = ""
		case "confirm":
			if carry == nil || carry.Language != d.Language {
				continue
			}
			for _, old := range carry.Blocks {
				if old.ID == b.ID && old.Fill == "confirm" && !old.Skipped && strings.TrimSpace(old.Text) != "" {
					b.Text = old.Text
				}
			}
		}
	}
	return d
}

func clone[T any](v T) T {
	var out T
	b, _ := json.Marshal(v)
	_ = json.Unmarshal(b, &out)
	return out
}

// refill replaces the document's values, and asks again for every confirmed text that now reads differently.
func (d *Document) refill(values map[string]string) {
	for i := range d.Blocks {
		b := &d.Blocks[i]
		if !b.Confirmed {
			continue
		}
		was, _ := fillText(b.Text, d.Values)
		if now, _ := fillText(b.Text, values); now != was {
			b.Confirmed = false
		}
	}
	d.Values = values
}

// unready is why the document cannot be submitted yet, or "".
func (d *Document) unready() string {
	for i, b := range d.Blocks {
		if b.Skipped {
			continue
		}
		if _, missing := fillText(b.Text, d.Values); len(missing) > 0 {
			return fmt.Sprintf("block %d has no value for {%s}: write it by hand or leave the block out", i+1, missing[0])
		}
		switch {
		case b.Type == "text" && strings.TrimSpace(b.Text) == "":
			return fmt.Sprintf("block %d is still empty", i+1)
		case b.Fill == "confirm" && !b.Confirmed:
			return fmt.Sprintf("block %d must be confirmed", i+1)
		case b.Type == "picture" && b.Picture == "":
			return fmt.Sprintf("block %d has no picture", i+1)
		}
	}
	return ""
}

// text is the document as plain text, for email.
func (d *Document) text() string {
	var out []string
	for _, b := range d.Blocks {
		if b.Skipped || b.Type == "signature" || b.Type == "letterhead" || strings.TrimSpace(b.Text) == "" {
			continue
		}
		s, _ := fillText(b.Text, d.Values)
		switch b.Type {
		case "heading":
			s = strings.ToUpper(s)
		case "table", "chart", "picture":
			s = "[" + s + "]"
		}
		out = append(out, strings.TrimSpace(plainText(s)))
	}
	return strings.Join(out, "\n\n")
}

var (
	escapePattern = regexp.MustCompile(`\\([*_\\.)-])`)
	alignPattern  = regexp.MustCompile(`(?m)^\{:(?:center|right|justify)\}`)
	emptyPattern  = regexp.MustCompile(`(?m)^\\$`)
	markPatterns  = []*regexp.Regexp{regexp.MustCompile(`\*\*(\S(?:[^\n]*?\S)?)\*\*`), regexp.MustCompile(`__(\S(?:[^\n]*?\S)?)__`), regexp.MustCompile(`\*([^\s*](?:[^\n*]*[^\s*])?)\*`)}
)

// plainText takes a text's marks out: **bold**, *italic*, __underlined__, {:center} at a paragraph's start, a lone
// backslash for an empty paragraph, and the backslash that keeps the next character as written.
func plainText(s string) string {
	s = emptyPattern.ReplaceAllString(alignPattern.ReplaceAllString(s, ""), "")
	var kept []string
	s = escapePattern.ReplaceAllStringFunc(s, func(m string) string {
		kept = append(kept, m[1:])
		return "\x00"
	})
	for _, p := range markPatterns {
		s = p.ReplaceAllString(s, "$1")
	}
	for _, k := range kept {
		s = strings.Replace(s, "\x00", k, 1)
	}
	return s
}

type documentEdit struct {
	Blocks []struct {
		Block
		Text      *string   `json:"text"`
		Show      *string   `json:"show"`
		Days      *int      `json:"days"`
		Lines     *[]string `json:"lines"`
		Width     *int      `json:"width"`
		Picture   *string   `json:"picture"`
		Confirmed *bool     `json:"confirmed"`
		Skipped   *bool     `json:"skipped"`
	} `json:"blocks"`
	Order   []string `json:"order"`
	Removed []string `json:"removed"`
}

// editDocument applies a person's edits: blocks changed by id, blocks added under a new id, their order, and added
// blocks taken out again. A template's block is never taken out, only left out with skipped.
func editDocument(t tx, d *Document, raw any) {
	var in documentEdit
	b, _ := json.Marshal(raw)
	if err := json.Unmarshal(b, &in); err != nil {
		api.BadField("document", "document must hold blocks, their order and those removed")
	}
	find := func(id string) int { return slices.IndexFunc(d.Blocks, func(b Block) bool { return b.ID == id }) }
	for _, id := range in.Removed {
		if i := find(id); i >= 0 {
			if !d.Blocks[i].Added {
				api.BadField("document", "block %q comes from the template: leave it out with skipped", id)
			}
			d.Blocks = slices.Delete(d.Blocks, i, i+1)
		}
	}
	for _, e := range in.Blocks {
		i := find(e.ID)
		if i < 0 {
			if e.Type == "" {
				api.BadField("document", "the report has no block %q", e.ID)
			}
			if !idPattern.MatchString(e.ID) || !slices.Contains(blockTypes, e.Type) || e.Type == "letterhead" {
				api.BadField("document", "block %q cannot be added", e.ID)
			}
			n := Block{ID: e.ID, Type: e.Type, Added: true}
			if n.Type == "text" {
				n.Fill = "standard"
			}
			d.Blocks = append(d.Blocks, n)
			i = len(d.Blocks) - 1
		}
		b := &d.Blocks[i]
		set(&b.Text, e.Text)
		set(&b.Show, e.Show)
		set(&b.Days, e.Days)
		set(&b.Lines, e.Lines)
		set(&b.Width, e.Width)
		set(&b.Skipped, e.Skipped)
		if e.Picture != nil && b.Type == "picture" {
			if *e.Picture != "" {
				mustPicture(t, *e.Picture)
			}
			b.Picture = *e.Picture
		}
		if e.Confirmed != nil {
			b.Confirmed = *e.Confirmed && b.Fill == "confirm"
		}
		if !b.Skipped {
			checkBlock(b, i+1)
		}
	}
	if len(d.Blocks) > maxDocBlocks {
		api.BadField("document", "a report has at most %d blocks", maxDocBlocks)
	}
	reorder(d, in.Order)
}

func set[T any](to *T, v *T) {
	if v != nil {
		*to = *v
	}
}

// reorder puts the blocks in the order given. One it does not name stays after the block it followed.
func reorder(d *Document, order []string) {
	if len(order) == 0 {
		return
	}
	at := map[string]int{}
	for i, id := range order {
		at[id] = i + 1
	}
	last := 0
	for _, b := range d.Blocks {
		if n, ok := at[b.ID]; ok {
			last = n
		} else {
			at[b.ID] = last
		}
	}
	slices.SortStableFunc(d.Blocks, func(a, b Block) int { return at[a.ID] - at[b.ID] })
}

func mustPicture(t tx, id string) *Picture {
	var p Picture
	if !hashPattern.MatchString(id) || !t.Get(kPictures, id, &p) {
		api.NotFound("picture", id)
	}
	return &p
}

func getTemplate(t tx, volcano string) (*Template, bool) {
	var x Template
	if volcano == "" || !t.Get(kTemplates, volcano, &x) {
		return nil, false
	}
	return &x, true
}

// layOut gives a new report its volcano's layout, when it has one for this kind.
func layOut(t tx, r *Report) {
	tpl, ok := getTemplate(t, r.Volcano)
	if !ok || !slices.Contains(tpl.Kinds, r.Kind) {
		return
	}
	var carry *Document
	for _, x := range reportsWhere(t, map[string]string{"volcano": r.Volcano, "kind": r.Kind, "status": "signed"}) {
		if x.PeriodStart.Before(r.PeriodStart) && x.Document != nil {
			carry = x.Document
			break
		}
	}
	r.Document = newDocument(tpl, carry)
}

// fillDocument reads what the document shows beyond the report's snapshot, and works out its values.
func (s *Service) fillDocument(ctx context.Context, r *Report, p period, loc *time.Location) {
	d := r.Document
	if d == nil {
		return
	}
	src := s.Sources
	if src == nil {
		src = noSources{}
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	x := readExtras(ctx, src, r.Volcano, p, loc, &d.Layout)
	d.Trend, d.Lines, d.Previous, d.TypeNames = x.trend, x.lines, x.previous, typeNames(x.types, d.Language)
	d.refill(reportValues(r, p, loc, x, s.now()))
}

// writeTexts sets the paragraphs written anew in each report. Standard and carried-over words are not reached here,
// so a proposed draft cannot change them.
func writeTexts(d *Document, raw any) {
	in, ok := raw.(map[string]any)
	if !ok || d == nil {
		api.BadField("texts", "texts holds the paragraphs of a report with a template, by block id")
	}
	for id, v := range in {
		text, isStr := v.(string)
		i := slices.IndexFunc(d.Blocks, func(b Block) bool { return b.ID == id && b.Fill == "write" })
		if i < 0 || !isStr || utf8Len(text) > maxBlockText {
			api.BadField("texts", "%q is not a paragraph to write, or its text is too long", id)
		}
		d.Blocks[i].Text = text
	}
}
