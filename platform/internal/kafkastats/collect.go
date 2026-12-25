package kafkastats

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	kafka "github.com/segmentio/kafka-go"
)

// Collector reads a Sample with the Kafka admin protocol.
type Collector struct {
	Client *kafka.Client
}

// Sample describes the cluster: metadata, offsets, topic configs, groups and their offsets.
func (c *Collector) Sample(ctx context.Context, now time.Time) (Sample, error) {
	s := Sample{At: now}
	md, err := c.Client.Metadata(ctx, &kafka.MetadataRequest{})
	if err != nil {
		return s, fmt.Errorf("metadata: %w", err)
	}
	for _, b := range md.Brokers {
		s.Brokers = append(s.Brokers, Broker{ID: b.ID, Host: b.Host, Rack: b.Rack, Controller: b.ID == md.Controller.ID})
	}
	sort.Slice(s.Brokers, func(i, j int) bool { return s.Brokers[i].ID < s.Brokers[j].ID })

	offsets := map[string][]kafka.OffsetRequest{}
	byName := map[string]*TopicSample{}
	for _, t := range md.Topics {
		if t.Internal || strings.HasPrefix(t.Name, "__") || t.Error != nil {
			continue
		}
		ts := TopicSample{Name: t.Name, Partitions: len(t.Partitions), Start: map[int]int64{}, End: map[int]int64{}}
		for _, p := range t.Partitions {
			ts.ReplicationFactor = max(ts.ReplicationFactor, len(p.Replicas))
			if len(p.Isr) < len(p.Replicas) {
				ts.UnderReplicated++
			}
			if p.Leader.ID < 0 || p.Leader.Host == "" {
				ts.Offline++
			}
			offsets[t.Name] = append(offsets[t.Name], kafka.FirstOffsetOf(p.ID), kafka.LastOffsetOf(p.ID))
		}
		s.Topics = append(s.Topics, ts)
	}
	sort.Slice(s.Topics, func(i, j int) bool { return s.Topics[i].Name < s.Topics[j].Name })
	for i := range s.Topics {
		byName[s.Topics[i].Name] = &s.Topics[i]
	}
	if len(offsets) > 0 {
		lo, err := c.Client.ListOffsets(ctx, &kafka.ListOffsetsRequest{Topics: offsets})
		if err != nil {
			return s, fmt.Errorf("offsets: %w", err)
		}
		for name, ps := range lo.Topics {
			ts := byName[name]
			if ts == nil {
				continue
			}
			for _, p := range ps {
				if p.Error != nil {
					continue
				}
				ts.Start[p.Partition], ts.End[p.Partition] = p.FirstOffset, p.LastOffset
			}
		}
		c.configs(ctx, byName)
	}

	groups, err := c.Client.ListGroups(ctx, &kafka.ListGroupsRequest{})
	if err != nil {
		return s, fmt.Errorf("groups: %w", err)
	}
	var ids []string
	for _, g := range groups.Groups {
		if g.ProtocolType == "" || g.ProtocolType == "consumer" {
			ids = append(ids, g.GroupID)
		}
	}
	sort.Strings(ids)
	if len(ids) == 0 {
		return s, nil
	}
	desc, err := c.Client.DescribeGroups(ctx, &kafka.DescribeGroupsRequest{GroupIDs: ids})
	if err != nil {
		return s, fmt.Errorf("describe groups: %w", err)
	}
	state := map[string]kafka.DescribeGroupsResponseGroup{}
	for _, g := range desc.Groups {
		state[g.GroupID] = g
	}
	for _, id := range ids {
		g := GroupSample{ID: id, State: state[id].GroupState, Members: len(state[id].Members), Committed: map[string]map[int]int64{}}
		of, err := c.Client.OffsetFetch(ctx, &kafka.OffsetFetchRequest{GroupID: id}) // no topics: every topic the group has committed
		if err != nil {
			return s, fmt.Errorf("offsets of group %s: %w", id, err)
		}
		for topic, ps := range of.Topics {
			if byName[topic] == nil {
				continue
			}
			m := map[int]int64{}
			for _, p := range ps {
				if p.Error == nil {
					m[p.Partition] = p.CommittedOffset
				}
			}
			g.Committed[topic] = m
		}
		s.Groups = append(s.Groups, g)
	}
	return s, nil
}

// configs fills retention and cleanup policy. A failure leaves them unknown rather than failing the sample: the
// offsets matter more, and DescribeConfigs needs an ACL of its own.
func (c *Collector) configs(ctx context.Context, byName map[string]*TopicSample) {
	var res []kafka.DescribeConfigRequestResource
	for name := range byName {
		res = append(res, kafka.DescribeConfigRequestResource{ResourceType: kafka.ResourceTypeTopic, ResourceName: name,
			ConfigNames: []string{"retention.ms", "retention.bytes", "cleanup.policy"}})
	}
	dc, err := c.Client.DescribeConfigs(ctx, &kafka.DescribeConfigsRequest{Resources: res})
	if err != nil {
		return
	}
	for _, r := range dc.Resources {
		ts := byName[r.ResourceName]
		if ts == nil || r.Error != nil {
			continue
		}
		for _, e := range r.ConfigEntries {
			switch e.ConfigName {
			case "retention.ms":
				ts.RetentionMs, _ = strconv.ParseInt(e.ConfigValue, 10, 64)
			case "retention.bytes":
				ts.RetentionBytes, _ = strconv.ParseInt(e.ConfigValue, 10, 64)
			case "cleanup.policy":
				ts.CleanupPolicy = e.ConfigValue
			}
		}
	}
}
