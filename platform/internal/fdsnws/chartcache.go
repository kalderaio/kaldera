package fdsnws

import (
	"container/list"
	"sync"
)

// chartCache keeps settled chart responses: a window that ended more than settledAfter ago no longer
// changes, so the same envelope or waveform requested by many analysts is read from the archive once. Entries are
// the encoded bodies, plain and gzipped, evicted least recently used beyond a byte budget. Access is checked before
// the cache is consulted, so a cached body is only ever served to a caller who may read the stream.
type chartCache struct {
	mu    sync.Mutex
	max   int
	size  int
	order *list.List // front = most recent
	items map[string]*list.Element
}

type cacheEntry struct {
	key       string
	plain, gz []byte
}

func newChartCache(maxBytes int) *chartCache {
	return &chartCache{max: maxBytes, order: list.New(), items: map[string]*list.Element{}}
}

func (c *chartCache) get(key string) (*cacheEntry, bool) {
	if c == nil || c.max <= 0 {
		return nil, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	el, ok := c.items[key]
	if !ok {
		return nil, false
	}
	c.order.MoveToFront(el)
	return el.Value.(*cacheEntry), true
}

func (c *chartCache) put(key string, plain, gz []byte) {
	if c == nil || c.max <= 0 {
		return
	}
	n := len(plain) + len(gz)
	if n > c.max/4 { // one huge response must not flush everything else
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.items[key]; ok {
		c.order.MoveToFront(el)
		return
	}
	c.items[key] = c.order.PushFront(&cacheEntry{key: key, plain: plain, gz: gz})
	c.size += n
	for c.size > c.max {
		el := c.order.Back()
		e := el.Value.(*cacheEntry)
		c.order.Remove(el)
		delete(c.items, e.key)
		c.size -= len(e.plain) + len(e.gz)
	}
}
