// Package storagestats measures where the platform keeps its data: ClickHouse tables, the waveform
// archive, segment files, registry files and PostgreSQL databases. Each store reports its size, what it is made of,
// and, where the data carries its own time, how much was added per day, so growth is known without keeping history.
package storagestats

import "time"

// Store is one place data is kept.
type Store struct {
	ID           string     `json:"id"` // clickhouse, archive, segments, registry, postgres
	Configured   bool       `json:"configured"`
	Error        string     `json:"error,omitempty"`
	Bytes        int64      `json:"bytes"`
	Items        int64      `json:"items"`          // rows, files, objects or databases, by store
	GrowthPerDay *float64   `json:"growth_per_day"` // bytes per day over the last full days; null when unknown
	Disk         *Disk      `json:"disk,omitempty"` // the capacity it can grow into, where known
	ByDay        []DayBytes `json:"by_day"`         // bytes per day of data, the last 30 days, oldest first
	Parts        []Part     `json:"parts"`          // tables, networks, kinds or databases, largest first
}

// Disk is a filesystem's capacity.
type Disk struct {
	Name  string `json:"name,omitempty"`
	Free  int64  `json:"free"`
	Total int64  `json:"total"`
}

// DayBytes is how much data of one UTC day a store holds.
type DayBytes struct {
	Day   string `json:"day"` // 2026-11-28
	Bytes int64  `json:"bytes"`
}

// Part is one component of a store.
type Part struct {
	Name         string `json:"name"`
	Bytes        int64  `json:"bytes"`
	Items        int64  `json:"items"`
	Uncompressed int64  `json:"uncompressed,omitempty"` // ClickHouse: the size before compression
	Partitions   int64  `json:"partitions,omitempty"`
	TTL          string `json:"ttl,omitempty"` // ClickHouse: the table's TTL expression, when it has one
}

// View is what GET /v1/storage serves.
type View struct {
	At       *time.Time `json:"at,omitempty"`
	Interval float64    `json:"interval_seconds"`
	Stores   []Store    `json:"stores"`
}
