package messaging

import (
	"context"

	"github.com/till-muellers/agent-message-bus/server/internal/platform/db"
	"github.com/till-muellers/agent-message-bus/server/internal/spaces"
)

// SubscriberIDsFor returns the agent ids the open topic reaches in m's space, the
// caller's included: every participant for all, else the topic's subscribers. An unknown
// or closed topic is not found. It only reads.
func (s *Service) SubscriberIDsFor(ctx context.Context, m spaces.Membership, topic string) ([]int64, error) {
	t, err := requireTopic(ctx, s.db, m, topic)
	if err != nil {
		return nil, err
	}
	return s.subscribersOf(ctx, s.db, m, t)
}

// subscribersOf returns the agent ids topic t reaches, ascending: every participant of
// m's space for all, else t's subscribers.
func (s *Service) subscribersOf(ctx context.Context, q db.DBTX, m spaces.Membership, t topicRow) ([]int64, error) {
	if t.name == allTopic {
		return s.spaces.ParticipantIDs(ctx, q, m.SpaceID)
	}
	return subscriberIDs(ctx, q, t.id)
}
