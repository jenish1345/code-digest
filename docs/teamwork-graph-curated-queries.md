# Teamwork Graph curated queries on one-atlas-imoi.atlassian.net

Captured 8 Dec 2026 from the Already Done connection check (GraphQL introspection, run as the
signed-in user). All take `first` (max 25) and `after` for paging.

## User-centred (17)
| Query | Args | Use in our apps |
|---|---|---|
| atlassianGoalByAri | id | |
| atlassianGoalUpdates | goalId | |
| atlassianTeamMembers | teamAri | App 1: team card |
| atlassianTeamsBySpace | spaceAri | App 1: page → owning team |
| atlassianUserAssignedJiraWorkItems | userId | |
| atlassianUserContent | userId, roles, since | App 1: author's other pages |
| atlassianUserCreatedLoomVideos | userId | |
| atlassianUserGoalsAndProjects | userId, roles | |
| atlassianUserInTeams | userId | **App 1: "by <person> (<team>)"** |
| atlassianUserLinkedExternalCalendarEvents | userId, window | |
| atlassianUserLinkedLoomMeetings | userId, window | |
| atlassianUserLinkedLoomVideos | userId, since | |
| atlassianUserPullRequests | userId, roles, since | App 1: author's PRs (App 2 optional) |
| atlassianUserRecentlyViewed | userId, since | |
| atlassianUserReportedJiraWorkItems | userId | |
| atlassianUserWorkItems | userId, roles, since | App 1: author's other issues |
| atlassianUserWorkQuery | userId | |

## Confluence page (4)
| Query | Args | Use |
|---|---|---|
| confluencePageContributors | id | App 1: credit contributors |
| confluencePageCreator | id | **App 1: page author** |
| confluencePageLinkedConfluencePages | id | App 1: related pages |
| confluencePageOwners | id | App 1: who to "Ask author" |

## Jira work item (8)
| Query | Args | Use |
|---|---|---|
| jiraSpaceWorkItems | spaceAri | |
| jiraWorkItemComments | id, since | |
| jiraWorkItemDevelopmentArtifacts | id | App 1: related PRs/branches |
| jiraWorkItemGoals | id | |
| jiraWorkItemHierarchy | id, kinds | |
| jiraWorkItemLinkedExternalDeployments | id | |
| jiraWorkItemLinkedExternalDesigns | id | |
| jiraWorkItemLinkedExternalPullRequests | id | **App 1: "related PRs" on a match** |

## What this confirms
- There is **no text/semantic search** query, so App 1 finds candidates with JQL/CQL as planned,
  then enriches each candidate here (creator → teams → linked PRs/pages).
- Return shapes and exact argument types still need checking per query on Day 2
  (introspect `type { ... }` for the ones in bold).
