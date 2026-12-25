// Package kafkastats reads the event streaming platform as a whole: every topic with its partitions,
// replication and retention, how fast it is written, and every consumer group with how far behind it is.
//
// It only describes the cluster: offsets, group offsets and topic configs. It never reads a message, so its Kafka
// user needs Describe and DescribeConfigs, not Read. Kafka's client protocol has no per-topic size on disk in the
// version of the client we use, so sizes are counts of retained messages, not bytes.
package kafkastats

import "time"

// Sample is one reading of the cluster.
type Sample struct {
	At      time.Time
	Brokers []Broker
	Topics  []TopicSample
	Groups  []GroupSample
}

// Broker is one Kafka broker.
type Broker struct {
	ID         int    `json:"id"`
	Host       string `json:"host"`
	Rack       string `json:"rack,omitempty"`
	Controller bool   `json:"controller"`
}

// TopicSample is a topic's shape and offsets at one moment.
type TopicSample struct {
	Name              string
	Partitions        int
	ReplicationFactor int
	UnderReplicated   int   // partitions with fewer in-sync replicas than replicas
	Offline           int   // partitions without a leader
	RetentionMs       int64 // -1 keeps forever; 0 when unknown
	RetentionBytes    int64 // -1 is unlimited; 0 when unknown
	CleanupPolicy     string
	Start             map[int]int64 // per partition: the oldest offset still kept
	End               map[int]int64 // per partition: the next offset to be written
}

// GroupSample is a consumer group's state and committed offsets at one moment.
type GroupSample struct {
	ID        string
	State     string // Stable, Empty, PreparingRebalance, CompletingRebalance, Dead
	Members   int
	Committed map[string]map[int]int64 // topic -> partition -> committed offset
}

// Point is one value of a series.
type Point struct {
	At time.Time `json:"at"`
	V  float64   `json:"v"`
}

// View is what GET /v1/streams serves.
type View struct {
	Configured bool        `json:"configured"`
	At         *time.Time  `json:"at,omitempty"`         // the latest good sample
	CheckedAt  *time.Time  `json:"checked_at,omitempty"` // the latest attempt
	Error      string      `json:"error,omitempty"`      // why the latest attempt failed
	Interval   float64     `json:"interval_seconds"`
	Brokers    []Broker    `json:"brokers"`
	Topics     []TopicView `json:"topics"`
	Groups     []GroupView `json:"groups"`
}

// TopicView is one topic with its write rate.
type TopicView struct {
	Name              string   `json:"name"`
	Partitions        int      `json:"partitions"`
	ReplicationFactor int      `json:"replication_factor"`
	UnderReplicated   int      `json:"under_replicated"`
	Offline           int      `json:"offline"`
	RetentionMs       int64    `json:"retention_ms"`
	RetentionBytes    int64    `json:"retention_bytes"`
	CleanupPolicy     string   `json:"cleanup_policy"`
	Retained          int64    `json:"retained"` // messages kept now
	Written           int64    `json:"written"`  // messages ever written (the sum of end offsets)
	Rate              *float64 `json:"rate"`     // messages per second over the last minute; null until two samples
	Series            []Point  `json:"series"`   // messages per second between samples
}

// GroupView is one consumer group.
type GroupView struct {
	ID      string           `json:"id"`
	State   string           `json:"state"`
	Members int              `json:"members"`
	Topics  []GroupTopicView `json:"topics"`
}

// GroupTopicView is how far one group is behind on one topic.
type GroupTopicView struct {
	Topic       string   `json:"topic"`
	Lag         int64    `json:"lag"`         // messages written but not yet committed
	LagSeconds  *float64 `json:"lag_seconds"` // lag at the topic's write rate; null when it cannot be estimated
	Rate        *float64 `json:"rate"`        // messages committed per second over the last minute
	Uncommitted int      `json:"uncommitted"` // partitions the group has never committed
	Expired     int64    `json:"expired"`     // messages deleted by retention before the group read them
	Series      []Point  `json:"series"`      // lag at each sample
}
