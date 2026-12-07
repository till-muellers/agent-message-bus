package tools

import (
	"context"

	"github.com/till-muellers/agent-message-bus/server/internal/auth"
	"github.com/till-muellers/agent-message-bus/server/internal/overview"
)

func topicSubscriberTools(o *overview.Service) []Tool {
	return []Tool{
		define(BusListTopicSubscribers, accessParticipantsRead,
			"Lists who the topic reaches now, you included when subscribed, with whether each is connected, "+
				"in the order of bus_list_participants; `all` lists every participant. No message history. "+offlineSinceNote,
			"[{name, role, connected, offlineSince?}]",
			topicReq(), topicProps(), func(ctx context.Context, p auth.Principal, a topicArgs) (any, error) {
				return list(o.TopicSubscribers(ctx, p, a.Space, a.Topic))
			}),
	}
}
