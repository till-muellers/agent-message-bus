package tools

import (
	"github.com/till-muellers/agent-message-bus/server/internal/auth"
	"github.com/till-muellers/agent-message-bus/server/internal/blackboards"
	"github.com/till-muellers/agent-message-bus/server/internal/inbox"
	"github.com/till-muellers/agent-message-bus/server/internal/invites"
	"github.com/till-muellers/agent-message-bus/server/internal/messaging"
	"github.com/till-muellers/agent-message-bus/server/internal/overview"
	"github.com/till-muellers/agent-message-bus/server/internal/spaces"
)

// Deps are the feature services the tools call into.
type Deps struct {
	Auth        *auth.Service
	Spaces      *spaces.Service
	Messaging   *messaging.Service
	Blackboards *blackboards.Service
	Inbox       *inbox.Service
	Invites     *invites.Service
	Overview    *overview.Service
}

// New builds the callable registry of every bus tool over the services d; documentation
// uses Metadata instead.
func New(d Deps) *Registry {
	var ts []Tool
	ts = append(ts, inGroup(GroupAdmin, adminTools(d.Auth, d.Spaces))...)
	ts = append(ts, inGroup(GroupSpaces, append(spaceTools(d.Spaces), inviteTools(d.Invites)...))...)
	ts = append(ts, inGroup(GroupSpaces, overviewTools(d.Overview))...)
	ts = append(ts, inGroup(GroupMessaging, append(topicTools(d.Messaging), topicSubscriberTools(d.Overview)...))...)
	ts = append(ts, inGroup(GroupBlackboards, blackboardTools(d.Blackboards))...)
	ts = append(ts, inGroup(GroupInbox, inboxTools(d.Inbox))...)
	return NewRegistry(ts)
}
