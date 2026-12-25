package broadcast

import (
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// Addresses

var (
	e164Re     = regexp.MustCompile(`^\+[1-9]\d{7,14}$`)
	emailRe    = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]{2,}$`)
	tgUserRe   = regexp.MustCompile(`^@[A-Za-z][A-Za-z0-9_]{4,31}$`)
	tgChatRe   = regexp.MustCompile(`^-?\d{5,15}$`)
	phoneStrip = regexp.MustCompile(`[\s().-]`)
	idPhoneRe  = regexp.MustCompile(`^\+62(\d{3})(\d{4})(\d{3,5})$`)
)

// NormalisePhone reads a phone number as E.164 (+6281200001234), accepting local Indonesian forms (0812…, 62812…);
// "" when it is not one.
func NormalisePhone(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	d := phoneStrip.ReplaceAllString(s, "")
	switch {
	case strings.HasPrefix(d, "00"):
		d = "+" + d[2:]
	case strings.HasPrefix(d, "0"):
		d = "+62" + d[1:]
	case len(d) > 2 && strings.HasPrefix(d, "62") && d[2] >= '0' && d[2] <= '9':
		d = "+" + d
	}
	if !e164Re.MatchString(d) {
		return ""
	}
	return d
}

func formatPhone(e164 string) string {
	if m := idPhoneRe.FindStringSubmatch(e164); m != nil {
		return fmt.Sprintf("+62 %s-%s-%s", m[1], m[2], m[3])
	}
	return e164
}

func isEmail(s string) bool { return emailRe.MatchString(strings.TrimSpace(s)) }

func isTelegram(s string) bool {
	s = strings.TrimSpace(s)
	return tgUserRe.MatchString(s) || tgChatRe.MatchString(s)
}

// addressFor is where a contact is reached on a channel: SMS uses the first mobile number (else the first number).
func addressFor(c *Contact, channel string) string {
	switch channel {
	case "email":
		if len(c.Emails) > 0 {
			return c.Emails[0].Address
		}
		return ""
	case "sms":
		for _, p := range c.Phones {
			if p.Label == "mobile" {
				return p.Number
			}
		}
		if len(c.Phones) > 0 {
			return c.Phones[0].Number
		}
		return ""
	case "whatsapp":
		return c.WhatsApp
	case "telegram":
		return c.Telegram
	}
	return ""
}

func validAddress(channel, address string) bool {
	switch channel {
	case "email":
		return isEmail(address)
	case "telegram":
		return isTelegram(address)
	}
	return NormalisePhone(address) != ""
}

// normaliseAddress is an address as it is stored and compared: E.164 for phones, lower case for email.
func normaliseAddress(channel, address string) string {
	switch channel {
	case "email":
		return strings.ToLower(strings.TrimSpace(address))
	case "telegram":
		return strings.TrimSpace(address)
	}
	if n := NormalisePhone(address); n != "" {
		return n
	}
	return strings.TrimSpace(address)
}

func addrKey(channel, address string) string {
	if channel == "" || address == "" {
		return ""
	}
	return channel + ":" + normaliseAddress(channel, address)
}

type channelField struct {
	key      string
	secret   bool
	optional bool
	kind     string // email, phone, number
}

// channelFields are the settings each channel needs before it can send; secrets are write-only.
var channelFields = map[string][]channelField{
	"whatsapp": {{key: "phone_number", kind: "phone"}, {key: "display_name"}, {key: "phone_number_id"}, {key: "business_account_id"}, {key: "access_token", secret: true}},
	"email": {{key: "from_name"}, {key: "from_address", kind: "email"}, {key: "reply_to", kind: "email", optional: true}, {key: "smtp_host"},
		{key: "smtp_port", kind: "number"}, {key: "smtp_username"}, {key: "smtp_password", secret: true}},
	"sms":      {{key: "provider"}, {key: "sender_id"}, {key: "api_key", secret: true}},
	"telegram": {{key: "bot_username"}, {key: "bot_token", secret: true}},
}

func missingFields(channel string, config map[string]string, secrets map[string]storedSecret) []string {
	var out []string
	for _, f := range channelFields[channel] {
		if f.optional {
			continue
		}
		if f.secret {
			if _, ok := secrets[f.key]; !ok {
				out = append(out, f.key)
			}
		} else if strings.TrimSpace(config[f.key]) == "" {
			out = append(out, f.key)
		}
	}
	return out
}

func fieldProblem(kind, value string) string {
	v := strings.TrimSpace(value)
	if v == "" || kind == "" {
		return ""
	}
	switch kind {
	case "email":
		if !isEmail(v) {
			return "email"
		}
	case "phone":
		if NormalisePhone(v) == "" {
			return "phone"
		}
	case "number":
		for _, r := range v {
			if r < '0' || r > '9' {
				return "number"
			}
		}
	}
	return ""
}

func senderOf(channel string, config map[string]string) string {
	switch channel {
	case "whatsapp":
		if config["phone_number"] == "" {
			return ""
		}
		p := NormalisePhone(config["phone_number"])
		if p == "" {
			p = config["phone_number"]
		}
		return strings.TrimSpace(config["display_name"] + " " + formatPhone(p))
	case "email":
		if config["from_address"] == "" {
			return ""
		}
		return strings.TrimSpace(config["from_name"] + " <" + config["from_address"] + ">")
	case "sms":
		return config["sender_id"]
	}
	return config["bot_username"]
}

// Audience

// matchesRules: every rule set must match; within a rule, any of its values. An empty segment matches no one.
func matchesRules(c *Contact, r *Rules, orgs map[string]*Organisation) bool {
	if r.empty() {
		return false
	}
	org := orgs[c.OrganisationID]
	if len(r.Regions) > 0 && !slices.Contains(r.Regions, c.Region) {
		return false
	}
	if len(r.OrgTypes) > 0 && (org == nil || !slices.Contains(r.OrgTypes, org.Type)) {
		return false
	}
	if len(r.Organisations) > 0 && (c.OrganisationID == "" || !slices.Contains(r.Organisations, c.OrganisationID)) {
		return false
	}
	if len(r.Languages) > 0 && !slices.Contains(r.Languages, c.Language) {
		return false
	}
	if len(r.Groups) > 0 && !slices.ContainsFunc(r.Groups, func(g string) bool { return slices.Contains(c.Groups, g) }) {
		return false
	}
	for _, ch := range r.HasChannel {
		if !validAddress(ch, addressFor(c, ch)) {
			return false
		}
	}
	return true
}

func isMember(c *Contact, g *Group, orgs map[string]*Organisation) bool {
	if g.Kind == "static" {
		return slices.Contains(c.Groups, g.ID)
	}
	return matchesRules(c, g.Rules, orgs)
}

// world is everything audience rules read, loaded once per request.
type world struct {
	contacts []*Contact
	orgs     map[string]*Organisation
	groups   map[string]*Group
	byID     map[string]*Contact
}

func loadWorld(t tx) *world {
	w := &world{contacts: allContacts(t), orgs: map[string]*Organisation{}, groups: map[string]*Group{}, byID: map[string]*Contact{}}
	for _, o := range allOrgs(t) {
		w.orgs[o.ID] = o
	}
	for _, g := range allGroups(t) {
		w.groups[g.ID] = g
	}
	for _, c := range w.contacts {
		w.byID[c.ID] = c
	}
	return w
}

func (w *world) orgName(c *Contact) string {
	if o := w.orgs[c.OrganisationID]; o != nil {
		return o.DisplayName
	}
	return ""
}

func (w *world) members(g *Group) []*Contact {
	var out []*Contact
	for _, c := range w.contacts {
		if isMember(c, g, w.orgs) {
			out = append(out, c)
		}
	}
	return out
}

// resolve is who a broadcast goes to: members of its groups and organisations, plus named contacts, minus exclusions.
func (w *world) resolve(a Audience) []*Contact {
	var chosen []*Group
	for _, id := range a.Groups {
		if g := w.groups[id]; g != nil {
			chosen = append(chosen, g)
		}
	}
	var out []*Contact
	for _, c := range w.contacts {
		if slices.Contains(a.Exclude, c.ID) {
			continue
		}
		in := slices.Contains(a.Contacts, c.ID) || (c.OrganisationID != "" && slices.Contains(a.Organisations, c.OrganisationID))
		for _, g := range chosen {
			if in {
				break
			}
			in = isMember(c, g, w.orgs)
		}
		if in {
			out = append(out, c)
		}
	}
	return out
}

func suppressionKey(channel, address string) string {
	family := "phone"
	if channel == "email" || channel == "telegram" {
		family = channel
	}
	return family + ":" + normaliseAddress(channel, address)
}

func suppressedSet(list []*Suppression) map[string]bool {
	out := map[string]bool{}
	for _, s := range list {
		out[suppressionKey(s.Channel, s.Address)] = true
	}
	return out
}

// exclusionFor is why a contact cannot be sent to on a channel, or "". Opt-out always wins, even for an emergency.
func exclusionFor(c *Contact, channel string, requiresOptIn bool, suppressed map[string]bool) string {
	address := addressFor(c, channel)
	if address == "" || !validAddress(channel, address) {
		return "no_address"
	}
	if suppressed[suppressionKey(channel, address)] {
		return "suppressed"
	}
	consent, ok := c.Consent[channel]
	if ok && consent.Status == "opted_out" {
		return "opted_out"
	}
	if requiresOptIn && (!ok || consent.Status != "opted_in") {
		return "no_opt_in"
	}
	return ""
}

func missingConsent(c *Contact) bool {
	for _, ch := range channelKinds {
		if _, ok := c.Consent[ch]; addressFor(c, ch) != "" && !ok {
			return true
		}
	}
	return false
}

func missingAddress(c *Contact) bool {
	for _, ch := range channelKinds {
		if validAddress(ch, addressFor(c, ch)) {
			return false
		}
	}
	return true
}

// Templates

var (
	contactVariables = []string{"name", "first_name", "organisation", "role", "region"}
	varRe            = regexp.MustCompile(`\{\{\s*([a-z][a-z0-9_]*)\s*\}\}`)
)

func variablesIn(text string) []string {
	var out []string
	for _, m := range varRe.FindAllStringSubmatch(text, -1) {
		if !slices.Contains(out, m[1]) {
			out = append(out, m[1])
		}
	}
	return out
}

func variantTexts(v *Variant, channels []string) []string {
	var out []string
	for _, ch := range channels {
		switch ch {
		case "email":
			out = append(out, v.EmailSubject, v.EmailBody)
		case "whatsapp":
			out = append(out, v.WhatsAppBody)
		case "sms":
			out = append(out, v.SMSBody)
		case "telegram":
			out = append(out, v.TelegramBody)
		}
	}
	return out
}

// templateVariables is every variable used in any variant, contact variables first.
func templateVariables(vs []Variant, channels []string) []string {
	if channels == nil {
		channels = channelKinds
	}
	seen := map[string]bool{}
	var out []string
	for i := range vs {
		for _, t := range variantTexts(&vs[i], channels) {
			for _, v := range variablesIn(t) {
				if !seen[v] {
					seen[v] = true
					out = append(out, v)
				}
			}
		}
	}
	rank := func(v string) int {
		if slices.Contains(contactVariables, v) {
			return 0
		}
		return 1
	}
	sort.SliceStable(out, func(i, j int) bool {
		if rank(out[i]) != rank(out[j]) {
			return rank(out[i]) < rank(out[j])
		}
		return out[i] < out[j]
	})
	return nonNil(out)
}

func broadcastVariables(vs []Variant, channels []string) []string {
	var out []string
	for _, v := range templateVariables(vs, channels) {
		if !slices.Contains(contactVariables, v) {
			out = append(out, v)
		}
	}
	return out
}

func contactValues(c *Contact, orgName string) map[string]string {
	first, _, _ := strings.Cut(strings.TrimSpace(c.DisplayName), " ")
	return map[string]string{"name": c.DisplayName, "first_name": first, "organisation": orgName, "role": c.Role, "region": c.Region}
}

// render fills {{variables}}; a missing value stays visible as [variable].
func render(text string, values map[string]string) string {
	return varRe.ReplaceAllStringFunc(text, func(m string) string {
		k := varRe.FindStringSubmatch(m)[1]
		if v := strings.TrimSpace(values[k]); v != "" {
			return values[k]
		}
		return "[" + k + "]"
	})
}

func bodyFor(v *Variant, channel string) string {
	switch channel {
	case "email":
		return v.EmailBody
	case "whatsapp":
		return v.WhatsAppBody
	case "sms":
		return v.SMSBody
	}
	return v.TelegramBody
}

func hasChannel(v *Variant, channel string) bool {
	if channel == "email" {
		return strings.TrimSpace(v.EmailSubject) != "" && strings.TrimSpace(v.EmailBody) != ""
	}
	return strings.TrimSpace(bodyFor(v, channel)) != ""
}

// pickVariant is the variant for a contact: the forced language, else the contact's own, else the first written.
func pickVariant(vs []Variant, mode, contactLanguage string) *Variant {
	want := mode
	if mode == "auto" {
		want = contactLanguage
	}
	for i := range vs {
		if vs[i].Language == want {
			return &vs[i]
		}
	}
	if len(vs) > 0 {
		return &vs[0]
	}
	return nil
}

const (
	gsmBasic = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
	gsmExt   = "^{}\\[~]|€"
)

// smsSegments is how many SMS segments a text takes: 160/153 characters in GSM-7, 70/67 when any needs UCS-2.
func smsSegments(text string) int {
	units, gsm := 0, true
	for _, r := range text {
		switch {
		case strings.ContainsRune(gsmBasic, r):
			units++
		case strings.ContainsRune(gsmExt, r):
			units += 2
		default:
			gsm = false
		}
		if !gsm {
			break
		}
	}
	single, multi := 160, 153
	if !gsm {
		units = 0
		for _, r := range text {
			if r > 0xffff {
				units += 2
			} else {
				units++
			}
		}
		single, multi = 70, 67
	}
	switch {
	case units == 0:
		return 0
	case units <= single:
		return 1
	}
	return (units + multi - 1) / multi
}

func messagesFor(channel string, v *Variant, values map[string]string) int {
	if channel != "sms" || v == nil {
		return 1
	}
	return max(1, smsSegments(render(v.SMSBody, values)))
}

// Time: Indonesia keeps no daylight saving, so each zone is a fixed offset.

var tzOffsetMin = map[string]int{"Asia/Jakarta": 420, "Asia/Makassar": 480, "Asia/Jayapura": 540, "UTC": 0}

func tzOffset(tz string) time.Duration {
	m, ok := tzOffsetMin[tz]
	if !ok {
		m = 420
	}
	return time.Duration(m) * time.Minute
}

func hhmm(s string) int {
	var h, m int
	fmt.Sscanf(s, "%d:%d", &h, &m)
	return h*60 + m
}

func overridesQuietHours(priority string) bool {
	return priority == "warning" || priority == "emergency"
}

// releaseTime is when a message due at `at` may leave: `at` itself, or the end of the quiet hours it falls in.
func releaseTime(at time.Time, q QuietHours, priority string) time.Time {
	if !q.Enabled || overridesQuietHours(priority) {
		return at
	}
	local := at.Add(tzOffset(q.Timezone))
	minute := local.Hour()*60 + local.Minute()
	s, e := hhmm(q.Start), hhmm(q.End)
	inside := (s <= e && minute >= s && minute < e) || (s > e && (minute >= s || minute < e))
	if !inside {
		return at
	}
	wait := (e - minute + 1440) % 1440
	return at.Truncate(time.Minute).Add(time.Duration(wait) * time.Minute)
}

// localDay is the calendar day in a zone holding t, for daily quotas.
func localDay(t time.Time, tz string) string {
	return t.Add(tzOffset(tz)).UTC().Format("2006-01-02")
}

func nextLocalMidnight(t time.Time, tz string) time.Time {
	o := tzOffset(tz)
	return t.Add(o).UTC().Truncate(24 * time.Hour).Add(24 * time.Hour).Add(-o)
}

// Duplicates

var titlesRe = regexp.MustCompile(`\b(bapak|bpk|ibu|bu|pak|dr|drs|ir|hj|h|s\.?t|s\.?pd|m\.?si|mr|mrs|ms)\b\.?`)
var nonLetterRe = regexp.MustCompile(`[^\p{L}\s]`)

func nameKey(name string) string {
	s := titlesRe.ReplaceAllString(strings.ToLower(name), " ")
	s = nonLetterRe.ReplaceAllString(s, " ")
	return strings.Join(strings.Fields(s), " ")
}

func editDistance(a, b string) int {
	ra, rb := []rune(a), []rune(b)
	d := make([]int, len(rb)+1)
	for i := range d {
		d[i] = i
	}
	for i := 1; i <= len(ra); i++ {
		prev := d[0]
		d[0] = i
		for j := 1; j <= len(rb); j++ {
			tmp := d[j]
			cost := 1
			if ra[i-1] == rb[j-1] {
				cost = 0
			}
			d[j] = min(d[j]+1, d[j-1]+1, prev+cost)
			prev = tmp
		}
	}
	return d[len(rb)]
}

func phonesOf(c *Contact) []string {
	var out []string
	for _, p := range c.Phones {
		if n := NormalisePhone(p.Number); n != "" {
			out = append(out, n)
		}
	}
	if n := NormalisePhone(c.WhatsApp); n != "" {
		out = append(out, n)
	}
	return out
}

func emailsOf(c *Contact) []string {
	var out []string
	for _, e := range c.Emails {
		if a := strings.ToLower(strings.TrimSpace(e.Address)); a != "" {
			out = append(out, a)
		}
	}
	return out
}

func pairKey(a, b string) string {
	if a < b {
		return a + "|" + b
	}
	return b + "|" + a
}

type Duplicate struct {
	Contacts []string `json:"contacts"`
	Reasons  []string `json:"reasons"`
}

// findDuplicates: contacts that are probably the same person (a shared email or phone number, or nearly the same
// name in the same organisation), joined into clusters. Pairs marked as different people are left out.
func findDuplicates(contacts []*Contact, dismissed map[string]bool) []Duplicate {
	reasons := map[string]map[string]bool{}
	add := func(a, b, r string) {
		if a == b {
			return
		}
		k := pairKey(a, b)
		if dismissed[k] {
			return
		}
		if reasons[k] == nil {
			reasons[k] = map[string]bool{}
		}
		reasons[k][r] = true
	}
	index := func(keyOf func(*Contact) []string, r string) {
		seen := map[string][]string{}
		var order []string
		for _, c := range contacts {
			done := map[string]bool{}
			for _, k := range keyOf(c) {
				if done[k] {
					continue
				}
				done[k] = true
				if _, ok := seen[k]; !ok {
					order = append(order, k)
				}
				seen[k] = append(seen[k], c.ID)
			}
		}
		for _, k := range order {
			ids := seen[k]
			for i := range ids {
				for j := i + 1; j < len(ids); j++ {
					add(ids[i], ids[j], r)
				}
			}
		}
	}
	index(emailsOf, "same_email")
	index(phonesOf, "same_phone")
	keys := make([]string, len(contacts))
	for i, c := range contacts {
		keys[i] = nameKey(c.DisplayName)
	}
	for i := range contacts {
		for j := i + 1; j < len(contacts); j++ {
			ka, kb := keys[i], keys[j]
			if ka == "" || kb == "" {
				continue
			}
			near := ka == kb || (min(utf8.RuneCountInString(ka), utf8.RuneCountInString(kb)) >= 6 && editDistance(ka, kb) <= 1)
			if near && (ka == kb || contacts[i].OrganisationID == contacts[j].OrganisationID) {
				add(contacts[i].ID, contacts[j].ID, "similar_name")
			}
		}
	}
	parent := map[string]string{}
	var find func(string) string
	find = func(x string) string {
		p, ok := parent[x]
		if !ok || p == x {
			return x
		}
		r := find(p)
		parent[x] = r
		return r
	}
	pairs := make([]string, 0, len(reasons))
	for k := range reasons {
		pairs = append(pairs, k)
	}
	sort.Strings(pairs)
	for _, k := range pairs {
		a, b, _ := strings.Cut(k, "|")
		parent[find(a)] = find(b)
	}
	type cluster struct {
		ids     map[string]bool
		reasons map[string]bool
	}
	clusters := map[string]*cluster{}
	for _, k := range pairs {
		a, b, _ := strings.Cut(k, "|")
		root := find(a)
		c := clusters[root]
		if c == nil {
			c = &cluster{ids: map[string]bool{}, reasons: map[string]bool{}}
			clusters[root] = c
		}
		c.ids[a], c.ids[b] = true, true
		for r := range reasons[k] {
			c.reasons[r] = true
		}
	}
	order := map[string]int{}
	for i, c := range contacts {
		order[c.ID] = i
	}
	out := []Duplicate{}
	for _, c := range clusters {
		d := Duplicate{}
		for id := range c.ids {
			d.Contacts = append(d.Contacts, id)
		}
		for r := range c.reasons {
			d.Reasons = append(d.Reasons, r)
		}
		sort.Slice(d.Contacts, func(i, j int) bool { return order[d.Contacts[i]] < order[d.Contacts[j]] })
		sort.Strings(d.Reasons)
		out = append(out, d)
	}
	sort.Slice(out, func(i, j int) bool { return order[out[i].Contacts[0]] < order[out[j].Contacts[0]] })
	return out
}
