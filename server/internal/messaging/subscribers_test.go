package messaging

import (
	"context"
	"slices"
	"testing"

	"github.com/till-muellers/agent-message-bus/server/internal/platform/apperr"
	"github.com/till-muellers/agent-message-bus/server/internal/platform/apperr/apperrtest"
	"github.com/till-muellers/agent-message-bus/server/internal/spaces"
)

func TestSubscriberIDsFor(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name  string
		steps []step
		topic string
		want  []int64
	}{
		{name: "the caller is included when subscribed", steps: []step{create("ann", "dev"), sub("bob", "dev")},
			topic: "dev", want: []int64{2, 3}},
		{name: "unsubscribed agents are not included", steps: []step{create("ann", "dev"), unsub("ann", "dev")},
			topic: "dev", want: []int64{}},
		{name: "all is every participant", topic: "all", want: []int64{1, 2, 3}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			w := newWorld(t)
			run(t, w, tc.steps)
			got, err := w.svc.SubscriberIDsFor(context.Background(), w.membership(t, "ann"), tc.topic)
			if err != nil || !slices.Equal(got, tc.want) {
				t.Fatalf("got %v, %v; want %v", got, err, tc.want)
			}
		})
	}
}

func TestSubscriberIDsForUnknownOrClosedTopic(t *testing.T) {
	t.Parallel()
	for _, topic := range []string{"nope", "dev"} {
		t.Run(topic, func(t *testing.T) {
			t.Parallel()
			w := newWorld(t)
			run(t, w, []step{create("ann", "dev"), closeT("ann", "dev")})
			_, err := w.svc.SubscriberIDsFor(context.Background(), w.membership(t, "bob"), topic)
			apperrtest.WantKind(t, err, apperr.NotFound, "topic "+topic+" not found in space alpha")
		})
	}
}

func run(t *testing.T, w *world, steps []step) {
	t.Helper()
	for _, s := range steps {
		if err := s(context.Background(), w); err != nil {
			t.Fatalf("step: %v", err)
		}
	}
}

func (w *world) membership(t *testing.T, name string) spaces.Membership {
	t.Helper()
	m, err := spaces.NewResolver(anyCredential{}).Resolve(context.Background(), w.db, w.p[name], space)
	if err != nil {
		t.Fatalf("resolving %s: %v", name, err)
	}
	return m
}
