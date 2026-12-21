package webui

import (
	"encoding/json"
	"net/http"

	watcherdb "github.com/mturley/watcher/db"
	"github.com/mturley/worktree/internal/notifyprefs"
	"github.com/mturley/worktree/internal/resources"
	"github.com/mturley/worktree/internal/selfid"
)

type resourceDTO struct {
	Type    string `json:"type"`
	ID      string `json:"id"`
	URL     string `json:"url"`
	Primary bool   `json:"primary"`
	// Mine: a PR the user opened, or a Jira issue assigned to or reported by
	// the user. Always false until selfid has resolved the source.
	Mine bool `json:"mine,omitempty"`
	// user-supplied custom metadata (from resources.SetMeta):
	CustomName        string `json:"custom_name,omitempty"`
	CustomDescription string `json:"custom_description,omitempty"`
	// enriched from watcher_resource_state (empty if never polled):
	Title                 string   `json:"title,omitempty"`                    // PR title or Jira summary
	ChannelName           string   `json:"channel_name,omitempty"`             // slack: cached #channel name
	HasUnread             bool     `json:"has_unread,omitempty"`               // slack: unread as of the last poll
	CreatedTS             string   `json:"created_ts,omitempty"`               // slack: root message ts (creation)
	UpdatedTS             string   `json:"updated_ts,omitempty"`               // slack: latest message ts
	LastRead              string   `json:"last_read,omitempty"`                // slack: Slack's read cursor as of the last poll
	State                 string   `json:"state,omitempty"`                    // PR state (open/closed/merged)
	ReviewDecision        string   `json:"review_decision,omitempty"`          // PR
	CIStatus              string   `json:"ci_status,omitempty"`                // PR
	Mergeable             string   `json:"mergeable,omitempty"`                // PR: CONFLICTING | MERGEABLE
	NewCommitsSinceReview bool     `json:"new_commits_since_review,omitempty"` // PR
	Author                string   `json:"author,omitempty"`                   // PR author
	Status                string   `json:"status,omitempty"`                   // Jira status
	Priority              string   `json:"priority,omitempty"`                 // Jira
	PriorityIconURL       string   `json:"priority_icon_url,omitempty"`        // Jira
	IssueType             string   `json:"issue_type,omitempty"`               // Jira
	IssueTypeIconURL      string   `json:"issue_type_icon_url,omitempty"`      // Jira
	Assignee              string   `json:"assignee,omitempty"`                 // Jira
	Reporter              string   `json:"reporter,omitempty"`                 // Jira reporter name (search only)
	Labels                []string `json:"labels,omitempty"`                   // Jira
	// PriorityRank is the Jira priority's position, 0 the highest. A pointer
	// because 0 is a real value that omitempty would otherwise drop.
	PriorityRank *int   `json:"priority_rank,omitempty"`
	UpdatedAt    string `json:"updated_at,omitempty"`   // resource_updated_at (RFC3339)
	CreatedAt    string `json:"created_at,omitempty"`   // PR/Jira creation time (watcher >= v0.15.0)
	UnreadCount  int    `json:"unread_count,omitempty"` // events newer than the read cursor, plus TaskUnreadCount; see unreadIndex.fill
	// TaskUnreadCount is the part of UnreadCount that is unread task events
	// of the tasks linking this resource. Those clear through each task's
	// own cursor (POST /api/task-read), not this resource's.
	TaskUnreadCount int `json:"task_unread_count,omitempty"`
	// non-slack: ts of the newest of the resource's OWN unread events (task
	// events excluded), from the same snapshot. Mark-all-read sends it as
	// through_ts — see unread.Summary.
	UnreadThroughTS string `json:"unread_through_ts,omitempty"`
	// Notify is this resource's explicit notification toggle in the
	// requesting worktree. The worktree-wide toggle is NotifyAll on the
	// worktree; the UI shows the effective state as their OR.
	Notify bool `json:"notify,omitempty"`
	// OpenTaskCount is how many open tasks link this resource
	// (tasks.OpenCounts' ByResource). Always sent, 0 included.
	OpenTaskCount int `json:"open_task_count"`
	// BlocksCount is how many open tasks this resource blocks, unresolved
	// blockers only (tasks.ResourceBlockCounts). Always sent, 0 included.
	BlocksCount int `json:"blocks_count"`
	// link: resolved page metadata (see internal/linkmeta)
	Description  string `json:"description,omitempty"`
	Image        string `json:"image,omitempty"`
	SiteName     string `json:"site_name,omitempty"`
	Favicon      string `json:"favicon,omitempty"`
	Embeddable   bool   `json:"embeddable,omitempty"`
	ResolveError string `json:"resolve_error,omitempty"`

	// Account IDs from the cached state, matched against selfid to say
	// whether a resource is the user's own. Never sent: the UI gets the
	// answer (see allResourceDTO), not the IDs.
	authorID   string // PR: GitHub databaseId
	assigneeID string // Jira accountId
	reporterID string // Jira accountId
	// RequestedReviewerIDs: PR, GitHub databaseIds of the requested
	// reviewers. Exported for the CLI; never sent over HTTP.
	RequestedReviewerIDs []string `json:"-"`
}

func (s *Server) handleWorktreeResources(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	if path == "" {
		writeError(w, http.StatusBadRequest, "missing path")
		return
	}
	out, err := s.WorktreeResources(path)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// WorktreeResources is the body of GET /api/resources: path's resources,
// filled with unread counts, task counts and notification toggles.
// Read-only, and usable on a Server that has only a DB.
func (s *Server) WorktreeResources(path string) ([]ResourceDTO, error) {
	rs, err := resources.Load(s.DB, path)
	if err != nil {
		return nil, err
	}
	self, err := selfid.Load(s.DB)
	if err != nil && s.Logger != nil {
		s.Logger.Printf("selfid.Load: %v", err)
	}
	ix := s.newUnreadIndex()
	prefs, err := notifyprefs.Get(s.DB, path)
	if err != nil {
		return nil, err
	}
	counts := s.openTaskCountsPriming(ix)
	blocks := s.resourceBlockCounts()
	out := make([]resourceDTO, 0, len(rs))
	for _, res := range rs {
		dto := s.newResourceDTO(res)
		ix.fill(&dto)
		dto.OpenTaskCount = resourceTaskCount(counts, dto.Type, dto.ID)
		dto.BlocksCount = blocks[dto.Type+":"+dto.ID]
		dto.Notify = prefs.Resources[notifyprefs.Key{Type: dto.Type, ID: dto.ID}]
		dto.Mine = isMine(dto, self)
		out = append(out, dto)
	}
	return out, nil
}

// newResourceDTO builds a resourceDTO from a resources.Resource, enriching it
// from watcher_resource_state. Shared by handleWorktreeResources (above) and
// handleWorktrees (worktrees.go), which build DTOs from the same underlying
// resources.Resource but for different purposes (full list vs. focus-only).
func (s *Server) newResourceDTO(res resources.Resource) resourceDTO {
	dto := resourceDTO{
		Type: res.Type, ID: res.ID, URL: res.URL, Primary: !res.Related,
		CustomName: res.CustomName, CustomDescription: res.CustomDescription,
	}
	s.enrichResourceDTO(&dto)
	return dto
}

// enrichResourceDTO looks up the cached watcher_resource_state row for the
// given resource and populates the DTO's metadata fields. If the resource
// was never polled (GetResourceState returns nil, nil) or the cached blob
// is malformed, the DTO is left with its enriched fields empty/zero -
// callers must not assume state is present. A real GetResourceState error
// (as opposed to the expected "never polled" nil) is logged, matching the
// resources.Load error-logging pattern in worktrees.go.
func (s *Server) enrichResourceDTO(dto *resourceDTO) {
	st, err := watcherdb.GetResourceState(s.DB, dto.Type, dto.ID)
	if err != nil {
		if s.Logger != nil {
			s.Logger.Printf("GetResourceState(%s,%s): %v", dto.Type, dto.ID, err)
		}
		return // degrade to empty enriched fields
	}
	if st == nil {
		return // never polled — expected, no log
	}
	var m map[string]any
	if json.Unmarshal([]byte(st.StateJSON), &m) != nil {
		return
	}
	dto.UpdatedAt = st.ResourceUpdatedAt
	switch dto.Type {
	case "pr":
		if v, ok := m["title"].(string); ok {
			dto.Title = v
		}
		if v, ok := m["state"].(string); ok {
			dto.State = v
		}
		if v, ok := m["review_decision"].(string); ok {
			dto.ReviewDecision = v
		}
		if v, ok := m["ci_status"].(string); ok {
			dto.CIStatus = v
		}
		if v, ok := m["mergeable"].(string); ok {
			dto.Mergeable = v
		}
		if v, ok := m["has_new_commits_since_review"].(bool); ok {
			dto.NewCommitsSinceReview = v
		}
		if v, ok := m["author"].(string); ok {
			dto.Author = v
		}
		if v, ok := m["author_id"].(string); ok {
			dto.authorID = v
		}
		if v, ok := m["created_at"].(string); ok {
			dto.CreatedAt = v
		}
		if raw, ok := m["requested_reviewer_ids"].([]interface{}); ok {
			for _, item := range raw {
				if id, ok := item.(string); ok {
					dto.RequestedReviewerIDs = append(dto.RequestedReviewerIDs, id)
				}
			}
		}
	case "jira":
		if v, ok := m["summary"].(string); ok {
			dto.Title = v
		}
		if v, ok := m["status"].(string); ok {
			dto.Status = v
		}
		if v, ok := m["priority"].(string); ok {
			dto.Priority = v
		}
		if v, ok := m["priority_rank"].(float64); ok {
			rank := int(v)
			dto.PriorityRank = &rank
		}
		if v, ok := m["priority_icon_url"].(string); ok {
			dto.PriorityIconURL = v
		}
		if v, ok := m["issue_type"].(string); ok {
			dto.IssueType = v
		}
		if v, ok := m["issue_type_icon_url"].(string); ok {
			dto.IssueTypeIconURL = v
		}
		if v, ok := m["assignee"].(string); ok {
			dto.Assignee = v
		}
		if v, ok := m["assignee_id"].(string); ok {
			dto.assigneeID = v
		}
		if v, ok := m["reporter"].(string); ok {
			dto.Reporter = v
		}
		if v, ok := m["reporter_id"].(string); ok {
			dto.reporterID = v
		}
		if v, ok := m["created_at"].(string); ok {
			dto.CreatedAt = v
		}
		if raw, ok := m["labels"].([]interface{}); ok {
			labels := make([]string, 0, len(raw))
			for _, item := range raw {
				if s, ok := item.(string); ok {
					labels = append(labels, s)
				}
			}
			if len(labels) > 0 {
				dto.Labels = labels
			}
		}
	case "slack":
		if v, ok := m["title"].(string); ok {
			dto.Title = v
		}
		if v, ok := m["has_unread"].(bool); ok {
			dto.HasUnread = v
		}
		if v, ok := m["channel_name"].(string); ok {
			dto.ChannelName = v
		}
		if v, ok := m["author"].(string); ok {
			dto.Author = v
		}
		if v, ok := m["created_ts"].(string); ok {
			dto.CreatedTS = v
		}
		if v, ok := m["updated_ts"].(string); ok {
			dto.UpdatedTS = v
		}
		if v, ok := m["last_read"].(string); ok {
			dto.LastRead = v
		}
	case "link":
		if v, ok := m["title"].(string); ok {
			dto.Title = v
		}
		if v, ok := m["description"].(string); ok {
			dto.Description = v
		}
		if v, ok := m["image"].(string); ok {
			dto.Image = v
		}
		if v, ok := m["site_name"].(string); ok {
			dto.SiteName = v
		}
		if v, ok := m["favicon"].(string); ok {
			dto.Favicon = v
		}
		if v, ok := m["embeddable"].(bool); ok {
			dto.Embeddable = v
		}
		if v, ok := m["resolve_error"].(string); ok {
			dto.ResolveError = v
		}
	}
}
