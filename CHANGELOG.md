## 3.4.0 - Saved table views and cluster isolation

- Save, rename and switch between named views for Pods, Deployments, StatefulSets, DaemonSets, Nodes and Services. The column menu remembers column order, visibility, widths, fill mode and sorting separately for each resource type.
- Switching views preserves the current filter and selection. Saved views stay on this computer and exclude resource data.
- Switching clusters or namespaces during a bulk operation no longer lets late results overwrite the active table. Pinned tabs check resource identity before reopening.
- KubeDeck restores the original kubeconfig if saving its replacement fails. Profile migration and session cleanup have additional safeguards.
- Automatic layout saves preserve existing preferences if local storage cannot be read. Port Forwards now follows the selected interface language.
- Pod terminals keep the first prompt even when it arrives with the connection acknowledgement.

## 3.3.3 - Cluster isolation and reliable resource tabs

- Finishing a bulk operation after switching clusters or namespaces leaves the current table and selection intact.
- If saving cluster settings fails after a kubeconfig replacement, KubeDeck restores the previous file and releases cached connections.
- Pinned tabs check the resource UID before reopening, ignore late responses after closing, and show the current cluster name after a rename.

## 3.3.2 - Clearer action scope and consistent cluster status

- Single-resource delete and Pod restart confirmations identify the cluster, namespace and resource without offering a shell command.
- The Events feed, resource details and LLM diagnostics use the most recent occurrence of an event series.
- Overview shows DaemonSet rollouts in progress even when every previous-revision Pod is ready. OnDelete DaemonSets are not treated as automatic rollouts.

## 3.3.1 - Safer deletion and more accurate statuses

- Delete confirmations show selected resources and the exact flags without offering an unscoped shell command. The in-app API still targets the selected cluster.
- RollingUpdate DaemonSets stay in progress when the API omits an updated-node count of zero.
- Recurring Events are sorted by their most recent occurrence rather than their initial timestamp.

## 3.3.0 - Deep Blue and resource favorites

- Choose Deep Blue in Settings for navy panels, clearer typography and labeled resource tabs. Existing themes remain available.
- Overview shows node groups in a searchable capacity table with CPU, RAM, and storage bars; the cluster profile no longer stretches with the group list.
- Pin frequently used resource types in the sidebar with the star. Pins are saved locally and open in the active cluster.
- Cluster buttons, Pods columns and CPU/memory bars keep their existing behavior.

- Edit kubeconfig and cluster labels in one dialog. Events shows the full feed by default; Problems shows current issues.
- Completed Deployment rollouts no longer show as in progress. Bulk deletion previews commands and flags before confirmation.
- Search Help, find updates and diagnostics in About, and use the table footer for counts and paging.

## 3.2.0 - Faster log viewing and configurable history

- Browse long Pod and Deployment logs without rendering every line. Follow keeps your place while you read older messages.
- Set local history limits in Settings > General. Defaults are 100,000 lines and 32 MiB of text per session, with 128 MiB shared across windows. A notice shows how many older lines were removed.
- Cluster buttons show up to four characters. Watch and cache diagnostics explain when tables reload and how many rows changed.
- Direct API mode reads YAML and handles node cordon and uncordon through client-go. An uncertain update triggers a status check without repeating the write.

## 3.1.0 - Incremental Kubernetes table updates

- Pods, Deployments, Services and Nodes reuse unchanged rows during live refreshes. A replacement object with the same name gets its own selection.
- Overview and Problems share a synchronized Pod list. Global search transfers smaller Pod records while keeping result order.
- Idle watches release their snapshots. Disconnecting a cluster now completes table requests that were waiting for its initial list.

## 3.0.0 - Kubernetes operations move to Go

- The desktop app now starts a bundled Go process for Kubernetes operations. The Node Gateway in Electron continues to handle the UI, confirmations and audit.
- Pod logs, watches, interactive terminals and port forwarding use the new runtime. Disconnecting a cluster or replacing its kubeconfig cancels its active requests.
- Keep system `kubectl` installed for YAML, describe, resource actions and CLI reads. Existing profiles and imported kubeconfigs remain in place.

## 2.34.1 - CPU quota display and dependency fixes

- **Resource quotas.** CPU usage and its quota share one unit. If either value reaches one core, the row shows both in cores, for example `22.5 / 40 cores`. Smaller pairs use millicores.
- **Security.** Updated `ws` in the desktop app and `cross-spawn`, `tar`, `minimatch` and `glob` in the build toolchain. The packaged app ships `ws` 8.23.1.

## 2.34.0 - Detachable terminals and logs

- Pod Terminal and Node SSH tabs can move into separate windows. Their live sessions and terminal history stay with them.
- Pod and Deployment logs can move into separate windows with their search, filters and scroll position. Pod Follow continues while browsing other resources.
- Windows releases include an x64 MSI, an installer EXE and a portable EXE.

## 2.33.2 - Resource workflow test coverage

- Added behavior tests for bulk actions across cluster switches, namespace
  scope during resource navigation, pod usage refresh and watch cleanup.

## 2.33.1 - Pod restart sorting and Windows MSI

- **Pods.** Restart sorting keeps its direction and order when the pod drawer opens. When Kubernetes reports `OOMKilled`, the cause appears next to the restart count and in the Problems table.
- **Columns.** The width controls and the column list stay in order and scroll in a short menu.
- **Windows.** The x64 build produces a native MSI for all users alongside the EXE installer and portable build. Update MSI installations with the newer MSI from Releases.

## 2.33.0 - Namespace exclusions and log search with context

- **Namespaces.** In All namespaces, exclude or restore individual namespaces
  from their rows. The selector remembers each cluster's scope. The exclusion
  applies to resource lists, Global Search and Overview, and new namespaces
  are included automatically.
- **Logs.** Search highlights text in the full log by default. Enable Matches
  only to show matching lines. Navigation keeps the current match when the
  view changes.
- **Build tooling.** Update Joi to 17.13.9 and the affected minimatch
  dependencies to 11.0.1.

## 2.32.5 - 7zip-bin is gone

No route changes. Node-only ownership stays at Node 60 / Python 0. The app is
unchanged.

**Build tooling.** A Grype scan of package-lock.json reported 20 7-Zip CVEs.
All of them were against the 7za.exe 21.07 inside 7zip-bin 5.2.0, the
package's last release, which nothing ran. electron-builder 26 resolves its own
7za from a checksum-pinned toolset (24.09 on Windows). The direct
devDependency is removed, together with repair-7zip-bin.ps1, the 7za check in
build-macos.sh and p7zip in the macOS build requirements.

Renderer tests: 340. Gateway tests: 245.

## 2.32.4 - Review fixes, and Electron 43.8.3 for the Trivy findings

No route changes. Node-only ownership stays at Node 60 / Python 0.

**Runtime and dependencies.** Electron 43.1.0 -> 43.8.3 (Chromium
150.0.7871.250, Node 24.22.0) fixes nine Electron CVEs; electron-updater
6.6.2 -> 6.8.12 brings builder-util-runtime 9.7.1, which no longer forwards
credentials across a cross-origin redirect. Build and development tools
(concurrently, vite, axios, undici and others) are updated as well. All 71
findings of the Trivy scan of package-lock.json are closed; npm audit reports 0.

**Secrets.** The LLM context redacts the YAML structurally - env values with a
sensitive name, Secret data under any key, last-applied-configuration. A
Secret key `__proto__` survives a save and `constructor` no longer breaks
the tab. YAML apply refuses `kind: List`. A refused settings save restores
the previous API key and no longer reports success.

**Crashes.** A malformed gateway request, a proxy password with a stray `%`,
a kubectl command cancelled before spawning, a failed port-forward spawn, a
socket message carrying an object and a terminal socket erroring during
authorization no longer throw in the main process.

**Statuses.** DaemonSets, Jobs (terminal conditions) and CronJobs are counted
from their own fields; completed Job pods and cordoned Ready nodes are not
problems; overlapping quotas are not summed; native sidecars count towards pod
requests; a recreated object does not inherit its predecessor's events.

**Leaks and races.** Idle kubectl watches are stopped, and a watch started
during a disconnect does not survive it; slow log consumers are bounded; stale
cache and usage samples are dropped after a clear; drawer, LLM and terminal
answers for an object no longer selected are ignored; YAML undo does not reach
into the previous resource; a namespace change asks before dropping a draft.
Request timeouts cover the response body.

**Also.** `auth can-i` with `--subresource` for exec and scale; imported
kubeconfigs keep relative certificate paths working; discovery lists resources
of non-preferred versions; search ranks before limiting; the SSH host-key
prompt is not cut off by the connect timeout; related resources honour
`matchExpressions` and projected volumes.

Renderer tests: 340. Gateway tests: 245.

## 2.32.3 - Init containers are seen, and their logs read

No route changes. Node-only ownership stays at Node 60 / Python 0.

**A pod held back by its init containers shows them.** A pod stuck on a
crashing init container read as plain Pending with no restarts, and the Logs
tab asked for the regular container, which kubectl refuses while the pod
initializes. The Logs tab now lists the init containers, marked "(init)", and
opens on the init step the pod is stuck on, moving on to the pod's container
once it starts. A failed logs request clears the tab instead of leaving the
Describe text counted as log lines. The pod row shows a cube for an init
container while it runs or fails, counts its restarts and names it first in
the problem reason; the Summary tab lists init containers too.

Renderer tests: 340. Gateway tests: 239.

## 2.32.2 - A resource tab whose object is gone says so plainly

No route changes. Node-only ownership stays at Node 60 / Python 0.

**The placeholder of a saved resource tab matches the app.** When a saved
resource tab could not show its object - a pod its Deployment had replaced, or
a cluster that did not answer - the drawer's place showed the raw status key
("Not-Found"), a plain browser button and an untranslated Retry. It is now a
card with the object's name, a translated message, a line on what happened,
and Retry and Close tab in the app's button style, in every theme. While the
tab opens the card says so without buttons. The tab label shows the status in
the interface language too.

Renderer tests: 336. Gateway tests: 238.

## 2.32.1 - The same labels on many nodes in one command

No route changes. Node-only ownership stays at Node 60 / Python 0.

**Nodes that get the same labels share one command.** A label change on many
nodes still ran one `kubectl label nodes <node>` per node, five at a time.
Nodes whose changes are the same now share one `kubectl label nodes a b c`,
so setting one label on every selected node is one command. Nodes that need
different changes - one already has the value, another still carries a label
being removed - get one command per distinct set of changes. A node that no
longer exists does not stop the others. The command preview in the labels
dialog groups the nodes the same way. Every node still has its own entry in
Local activity.

Renderer tests: 336. Gateway tests: 238.

## 2.32.0 - Bulk actions in one request, and a drain that cordons every node first

One new route: `POST /clusters/{cluster_id}/resources/{resource}/bulk-action`.
Node-only ownership moves to Node 60 / Python 0.

**Bulk actions in one request.** Deleting many objects, and cordoning,
uncordoning, draining or relabelling many nodes, used to send one request per
row, one after another, and each one asked `kubectl auth can-i` again. Now one
request carries them all and answers with a result per object. Each
permission is asked once. A delete names every object of a namespace in one
`kubectl delete`, and cordon and uncordon name every selected node in one
command; when kubectl stops on a node that does not exist, the other nodes are
tried again without it. Labels run five nodes at a time. Every object still
has its own audit entry, and a partial failure names the objects that failed.

**A drain cordons every selected node first.** Draining nodes one after
another let pods evicted from the first node land on the next one in line,
which then had to evict them again. A bulk drain now cordons every selected
node in one command, then drains five nodes at a time. A node that could not
be cordoned is not drained. The confirmation shows the cordon before the
drains.

**A name beginning with "-" is refused.** The action routes accepted a name
such as `--all`, which kubectl would have read as a flag. Kubernetes names
never begin with "-", and both action routes now refuse one.

Renderer tests: 336, up from 334. Gateway tests: 238, up from 230.

## 2.31.0 - Labels on many nodes at once

No new route: the resource action route takes one more action, `label`.
Node-only ownership stays at Node 59 / Python 0.

**Labels on the selected nodes.** A Labels (N) button beside Cordon, Uncordon
and Drain opens a dialog with every label the selected nodes carry, how many
of them carry it and with which values, and a choice per label: keep, set one
value on all, or remove. New labels are added below. The dialog shows what
each node will get and the `kubectl label` command for it before anything is
sent; Apply sends one request per node with only what that node needs, and a
node that already matches is not touched. Roles, topology and other labels
under `kubernetes.io` or `k8s.io` sit in a folded group with a warning. The
labels kubelet writes from the machine - hostname, os, arch, instance-type -
are not offered, and the gateway refuses them.

**The `label` action.** Every key and value is checked against the Kubernetes
rules before it becomes a kubectl argument, so neither can be read as a flag.
The action checks `auth can-i patch nodes`, adds `--overwrite` only when a
value is set, and records the changes in the audit log.

Renderer tests: 334, up from 327. Gateway tests: 230, up from 229.

## 2.30.1 - A saved kubeconfig takes effect on screen, and a Windows file keeps its line endings

No route changes. Node-only ownership stays at Node 59 / Python 0.

**Saving the kubeconfig of an unavailable cluster changed nothing on screen.**
Only the active cluster was opened again after a save. A cluster that had
failed to open sits behind the "cluster unavailable" panel and is not the
active one, so nothing followed the save but the silent retry every ten
seconds, which never replaces the error on screen - the error from before the
edit stayed, and the edit looked as if it had not been kept. The cluster
controller now decides what follows a save: an open or unavailable cluster is
opened again in the open, so the screen shows the result of the new
kubeconfig; any other cluster has the config re-read, because the save
disconnected it on the backend. The same from the cluster menu and Settings.

**A CRLF kubeconfig keeps its line endings.** The editor works in LF, so a
Windows kubeconfig counted as changed before a key was pressed and came back
from a save in LF. It is shown in LF and written back in the file's own line
ending.

Renderer tests: 327, up from 323. Gateway tests: 229, unchanged.

## 2.30.0 - Secrets as base64, ready to edit; a right-click pastes in a terminal

No new routes. Node-only ownership stays at Node 59 / Python 0. The Secret
`keys` and `update` routes gain fields.

**The Secret tab shows values as base64, ready to edit.** Each value is on
screen as the manifest holds it - the YAML tab already showed the same base64 -
in a field that can be edited at once. The eye decodes a value to text and
back; decoding is what the audit log records, once per key per load. Save
writes immediately, with no confirmation, and an edit nobody saved is dropped
without a question when the Secret is left. The Reveal step, the 30-second
auto-hide and the `secretRevealTimeoutSeconds` setting are gone. A value is
edited as text only when its bytes survive UTF-8 unchanged; binary and other
non-UTF-8 values stay base64 and are edited that way. `keys` sends each value's
base64 unless it is too large to reveal, and `update` takes `encoded` - base64
written as it is - beside the text `value`.

**A right-click in a terminal pastes.** Selecting text already copied it; a
right-click now pastes, in the pod terminal and in node SSH, through xterm's own
paste, as Ctrl+V does. The clipboard is read in the main process. On macOS a
right-click no longer selects the word under it first.

**Scale opens on the current replica count.** The field always started at 1,
so confirming the dialog as it opened scaled a workload down to one replica.

Renderer tests: 323, up from 320. Gateway tests: 229, unchanged.

## 2.29.1 - A large custom resource list no longer freezes KubeDeck

No route changes. Node-only ownership stays at Node 59 / Python 0.

**Argo CD Applications in all namespaces froze the application.** Over 64 MB
of JSON: the table's load failed on its size limit while the watch read the
same list beside it, and kept every Application whole in memory - resource
tree, sync history - in the main process, twice when a namespace watch ran
too. A watched custom resource is now kept as its row reads it (metadata,
phase, the last condition, spec.type): a few hundred bytes instead of the
object, the same row. A table's load takes its list from the scope's API
watch, starting it or waiting for the one starting, so the list is read once
and under the watch's larger limit; a scope that cannot be watched over the
API is not retried from a load for two minutes and never starts a kubectl
watch.

Renderer tests: 320, unchanged. Gateway tests: 229, up from 226.

## 2.29.0 - Reads and watches go straight to the Kubernetes API

No route changes. Node-only ownership stays at Node 59 / Python 0.

**Every read started a kubectl process.** A table, its refresh, its usage
columns, a search, Overview and Problems each started kubectl: on Windows with
an antivirus that is hundreds of milliseconds before the request leaves, plus
the kubeconfig's auth plugin and a new TLS handshake, every time. KubeDeck now
reads the API server itself over one kept connection per cluster, from the
kubeconfig's current context: client certificates, tokens, token files, exec
plugins (run once per credential lifetime, again after a 401) and HTTP proxies
from the kubeconfig or the environment, CIDR entries in NO_PROXY included. It
answers `get --raw`, `get <type> [name] [-n|-A] [selectors] -o json` for
built-in and `<plural>.<group>` types, and `api-resources` from aggregated
discovery. Errors keep kubectl's codes and wording. A kubeconfig with an
`auth-provider`, impersonation, basic auth or a SOCKS proxy, and any TLS, proxy
or plugin failure kubectl might not share, goes to kubectl as before. Settings
→ General → "Read through the Kubernetes API directly" turns it off. Measured on
k3s 1.35: table lists 3-4 ms against 22-30 ms, search 18 ms against 159 ms,
related resources 8 ms against 95 ms.

**Usage came from `kubectl top`.** It is read from the Metrics API it stood for,
rendered the way `kubectl top` rendered it; node percentages come from the
allocatable the rows already carry.

**Argo CD Applications did not open.** A namespace of Applications timed out
after 30 s: custom resources still went through `kubectl get -o json`, which
re-encodes objects that carry their whole resource tree. They are read from
their API path now, the version found through their group's discovery.

**A watch event reloaded the whole list from the cluster.** Table watches run
over the API connection: a LIST, then a WATCH from its resourceVersion, the list
kept in memory and every event applied to it. The reload an event triggers is
answered from memory. A 410 relists, a lost connection relists after a pause, a
refusal ends the watch as before. Right after a change made from KubeDeck, lists
come from the server until the watch reports it. A watch nobody listens to for
five minutes stops. Clusters the client cannot use keep the kubectl watch.

Renderer tests: 320, unchanged. Gateway tests: 226, up from 191.

## 2.28.3 - A large cluster opens fast, log colours, port forwarding a Service

No route changes. Node-only ownership stays at Node 59 / Python 0.

**Log colours were printed as text.** Escape sequences from programs that colour
their output showed as a box and `[32m`. They are read as colours now, in the
pod terminal's palette and the theme's; a colour carries to the next line until
reset. Search, the filter, copy and the "Current view" download work on the
text on screen; the full download stays as the cluster sends it.

**A Service's port forward was not found.** It was an unlabelled icon in the
header, the Related tab's icon. "How to reach it" has a button per TCP port now,
opening the window on that port; the window offers a Service only its own ports,
not the targetPorts and nodePorts `kubectl port-forward svc/` refuses; an
ExternalName or UDP-only Service offers none. Port forwarding has its own icon,
two opposite arrows.

**The cluster name scrolled away** with the resource tree. It stays at the top
of the sidebar now.

**A large cluster took seconds to show its first rows.** With ~1700 pods the
table stayed blank for 3-4 s, nearly all of it spent in kubectl, not in
rendering. Built-in lists are read with `kubectl get --raw` from their API path:
`get pods -A -o json` spent 1.2-1.4 s re-encoding every object, the raw read
takes about 0.1 s, on every open and every relist. Custom resources, and a
server that does not serve the path, still go through `kubectl get`. Opening a
cluster no longer runs `cluster-info` (the namespace list is the reachability
check) and no longer waits for discovery before the first list. A pod list
waits at most 300 ms for `kubectl top` and otherwise goes out with the usage
already recorded, filled in again two seconds later. Measured on 1700 pods with
60 ms of API latency: 2.2-2.6 s from the click to the first rows before,
0.6 s after.

**Background polling.** Namespaces are asked once a minute instead of at the
table's interval, and not again right after an open that already returned them.
Namespaces, Overview, Problems and the table's fallback poll skip their ticks
while the window is hidden.

Renderer tests: 320, up from 307. Gateway tests: 191, up from 187.

## 2.28.2 - Typing works after a question, the desktop log stops at 20 MB

No route changes. Node-only ownership stays at Node 59 / Python 0.

**A question could take the keyboard away.** Leaving an edited YAML or unsaved
settings, removing a cluster and closing an edited kubeconfig asked through
window.confirm. On Windows that dialog could leave the window with no keyboard
focus: the caret blinked in the table filter and no key reached it until a
reload. They are asked in an in-app dialog now, which returns focus to the field
it came from; nothing is asked when nothing would be lost.

**desktop.log grew without end.** A line per kubectl call came to over 100 MB in
ten days. It now starts again at 20 MB and keeps `desktop.previous.log`, the way
the audit log already did, through one shared helper.

Renderer tests: 307, up from 301. Gateway tests: 187, up from 186.

## 2.28.1 - No sideways scrolling over empty columns

No route changes. Node-only ownership stays at Node 59 / Python 0.

**A table scrolled sideways over empty space.** A column keeps its width per
resource in every cluster, so Node fitted to one cluster's long node names
stayed wide in a cluster with short ones, and the table ran past the window with
nothing to scroll to. While a table does not fit, a text column is drawn no
wider than its longest value and header, and the rest goes to the end of the
row. Kept widths are unchanged, a column cut short keeps its width, and a table
that fits is untouched.

Renderer tests: 301, up from 300.

## 2.28.0 - What's new before you update, one button style, ages in years

No route changes. Node-only ownership stays at Node 59 / Python 0.

**About shows what a new version changes.** A check that found a newer version
said only its number. The Updates card now shows it in a panel with the version
installed now, the notes of every release skipped - taken from GitHub, rebuilt
from a short list of tags, without their Verification section - and the step
that gets it: Download, then Restart and install, or the releases page for a
portable build. Download progress is a bar.

**Buttons in Settings and About are one size.** Nothing set a font size for the
page, so unsized buttons drew at 16px beside 13px ones, at four heights. All of
them are 32px and 13px now, with one primary, danger and disabled look. Remove
on a cluster is red, and the activity log's entries say Copy JSON rather than
Copy error.

**Ages past a year are written in years**, as kubectl writes them: 1y35d, not
400d.

Renderer tests: 300, up from 296. Gateway tests: 186, up from 185.

## 2.27.1 - Compact tables reach the edge of the window

No route changes. Node-only ownership stays at Node 59 / Python 0.

**A compact table stopped halfway across the window.** 2.26.0 made tables as
wide as their columns, and the header, the row lines, the hover and the
selection ended with the last column, so the table looked cut off. The columns
keep their widths; an empty last column now takes the rest of the row, and the
table reaches the right edge again. Stretched tables are unchanged.

Renderer tests: 296, up from 295.

## 2.27.0 - Settings in sections, updates without the installer wizard

No route changes. Node-only ownership stays at Node 59 / Python 0.

**Settings is laid out in sections.** It was one column three screens long,
with bare fields, cards in three different styles, a lone Open logs button and
Local activity behind a button of its own. Sections are listed on the left -
General, Clusters, SSH, LLM, Diagnostics, Local activity - and one is shown at a
time; the last one opened is where Settings opens next, and a section holding
unsaved changes is marked. Every card has one look and one button style;
checkboxes sit on the line of their label instead of on a line of their own as
a 34px box. The diagnostics cards and the activity log read in Russian.

**Installing an update no longer runs the installer wizard.** "Restart and
install" installed the update visibly, and the installer - which is not
one-click - walked through its folder, options and Finish again. It installs
silently into the folder it was installed to, and KubeDeck starts again.

**The remembered SSH host keys table in Settings was broken.** Its last cell
carried a flex layout class, which took it out of the table's columns: every
row came out narrower than the header and the Forget button was cut off at its
edge. The fingerprint - what the table is for - was cut to an ellipsis by the
fixed layout all tables share. The cell is a plain table cell, the table is
laid out by content, and fingerprints wrap and are shown whole.

Renderer tests: 295, up from 293.

## 2.26.0 - Compact tables

No route changes. Node-only ownership stays at Node 59 / Python 0.

**Tables no longer stretch their columns across a wide monitor.** A table is as
wide as its columns; the columns menu can stretch it to the window instead,
remembered per resource tab. "Fit columns to content" sets every column to its
longest value on screen, and a double-click on a column border fits just that
column. Columns can be narrower than before (48px, down from 72px).

## 2.25.0 - Node pressure in Status, the open cluster above the tree, column choices stick

No route changes. Node-only ownership stays at Node 59 / Python 0.

**A node under pressure looked healthy in the Nodes table.** The Status column
printed only "Ready", so a node with MemoryPressure, DiskPressure, PIDPressure
or NetworkUnavailable read the same as a healthy one. The column now shows every
condition that is True in amber before a green Ready (or a red NotReady), with
SchedulingDisabled after it; hovering a word shows the kubelet's reason and
message, and the table filter finds nodes by them.

**The columns chosen for a table did not survive a restart.** One table serves
every resource tab; switching tabs kept the previous tab's widths, order and
hidden columns on screen and then saved them under the new tab. Each tab now
reads its own choice when it opens, and a change made just before switching
away is still written.

**The Save button in Settings is always in view.** It sat halfway down the
form; it now sits in a bar pinned to the top, which also says when there are
unsaved changes. Leaving Settings from the sidebar, a workspace tab or the
command palette with changes not saved asks first.

**Adding a cluster starts where the last one came from.** The kubeconfig picker
opens in the folder the previous kubeconfig was picked from.

**An imported cluster is named after the cluster in its kubeconfig** - the one
the current context points at, or the first one listed - instead of after the
file. A file that names no cluster, or does not parse, still goes by its file
name.

**The open cluster is named above the resource tree.** Its avatar in the rail's
colour and its full name replace the product name at the top of the sidebar;
a click opens the cluster's menu. The rail's right-click menu grew the same
items: connect, disconnect, rename, edit kubeconfig, settings and remove. A
cluster's tooltip now names its API server, so clusters that share a name can be
told apart.

A kubeadm kubeconfig names every cluster "kubernetes"; such a generic name is
replaced on import by the API server's host.

**The cluster list in Settings was cramped.** The name and path now take the
first line of a card, with the order arrows, and the actions sit under them;
the Settings column is wider. "Stored locally on this Mac" now says "this
computer".

**A polishing pass fixed what the new features and older code let slip.**
Settings edits no longer vanish when the config is fetched again (importing,
renaming or opening a cluster from Settings did it), and leaving is asked about
only when Settings is actually left. A workspace tab whose cluster cannot be
opened stops "loading"; failed opens and removals are shown instead of escaping
as unhandled rejections. A table filter no longer follows you to the next
resource tab, nodes sort on the conditions they show, the tab strip scopes
ClusterRoles to _cluster like the tree, a double Enter cannot rename twice, and
Save is disabled with nothing to save. Cluster menus stay inside the window, the
API server survives a reorder, a kubeconfig imported twice is told apart by
" (2)", and Settings cards name the server instead of a UUID path. Confirmations
are translated. Removed: 746 lines of dead CSS, 34 unused translation keys, 15
copies of one helper and three dead exports.

**A second polishing pass.** A Secret value revealed on one Secret no longer
stays on screen - without its auto-hide - when another Secret is selected, and
an LLM answer no longer lands under the object the drawer moved to. Overview
and Problems no longer show the previous cluster's data under the next one;
polls stop wiping the error banner, and Problems and Port forwards show a
failure once instead of twice. The drawer, its dialogs, the log viewer and the
port-forward panel are translated. Cached node disk readings go on the table
in one update, and a release contract now rejects raw control characters in
the sources.

**A third pass.** Opening Settings - also through the error banner's "Open
settings" - no longer takes down the error that sent you there, and the audit
log no longer reloads on every keystroke in Settings. The command palette keeps
the item you arrowed to when the table refreshes under it, and scrolls it into
view. The window reopens where it was closed, the terminal panel keeps its
height and names the container a terminal was switched to, and the Secret tab
is translated. Links to the system browser are checked by parsing them, and a
full localStorage no longer throws.

Renderer tests: 291, up from 269. Gateway tests: 185, up from 182.

## 2.24.5 - Node disk bars no longer flicker

No route changes. Node-only ownership stays at Node 59 / Python 0.

**On the Nodes table the Disk bars kept flashing.** A node list refresh replaces
every row, and the rows it brings carry no disk reading: that comes from each
node's kubelet, separately. The watch refreshes the list whenever a kubelet
reports in, so on a wide cluster the Disk bars went blank and came back from the
cache over and over. A refresh now keeps the reading on screen until the disk
loader replaces it.

Renderer tests: 269, up from 268.

## 2.24.4 - Following a pod's logs no longer flashes

No route changes. Node-only ownership stays at Node 59 / Python 0.

**With Follow on, the Logs tab flashed between the log and "No log lines".**
Every table refresh hands the drawer a new row object for the same pod, and the
log stream was keyed by that object: each refresh closed the stream, opened a
new one, and the new one began by clearing the tab. The stream is now keyed by
the pod, namespace, container and tail settings; a reconnect keeps the lines on
screen until the new tail replaces them; a stream that ended because the
container stopped is not reopened every second, and a failing one is retried
further apart. The hint that still said Follow "refreshes every 3 seconds" now
says it streams.

Renderer tests: 268, up from 265.

## 2.24.3 - A failed refresh keeps what you were reading

No route changes. Node-only ownership stays at Node 59 / Python 0.

**A failed refresh keeps the last good rows** of the scope on screen, with a bar
naming the time they were read, the reason, and Retry. A permission error, a
different scope or a lost cluster still clear them.

**The error panel offers the next step**: Open Settings when kubectl is missing,
Retry when the error is the table's own failed load - and nothing where a retry
would repeat the wrong request. **The port-forward window** follows the
interface language.

**Live updates are checked through every order of events.** The logic moved out
of the React hook into a session driven by a test through all 46,656 sequences
of six events against a model of the gateway. It found two gaps: a watch that
died before its socket opened, and a refused start, both left changes
unreloaded once a watch came back. Both reload now.

Renderer tests: 265, up from 259. Gateway tests: 182.

## 2.24.2 - What the screen says is what the cluster is doing

No route changes. Node-only ownership stays at Node 59 / Python 0.

**A table no longer stops updating silently.** When the kubectl behind a live
table ended on its own, the socket stayed up on its heartbeat and polling stayed
off. The gateway now announces the end (`watch.ended`); the table falls back to
polling, reloads what it missed and restarts the watch with a growing delay. A
watch that failed with `error` before `close` no longer erases the record of
its replacement, which used to start a second kubectl.

**A refused resource is not a lost cluster.** `forbidden` on one list no longer
drops the cluster, its namespaces and every table.

**The table tells loading, failure, empty and filtered apart**, marks a refresh
of visible rows as *updating...*, and its loading flag is cleared by the request
that set it rather than by a 700 ms timer.

**Search** keeps the gateway's matches, ignores late answers, says when a result
is partial, limited or failed, runs custom-resource discovery inside its budget
and shares it between keystrokes. **Cluster switches** no longer let a late CRD
list or namespace list land on the next cluster, and a slow namespace list is no
longer cancelled on every refresh tick. **Errors** are titled and explained in
the interface language, with the code folded into technical details.

Gateway tests: 182, up from 174. Renderer tests: 259.

## 2.24.1 - Saving a Secret, which had never worked

No route changes. Node-only ownership stays at Node 59 / Python 0.

**Editing a Secret value could not be saved, on any platform.** The update ran
`kubectl patch --type=json --patch-file=-`, and `--patch-file` has no reading of
`-` - kubectl opens the path it is handed, so the patch was looked for in a file
named `-` and every save ended in `unable to read patch file`. It had shipped
that way because the Secret contract covered keys, reveal and copy, and stopped
where the write began. The write now goes through `kubectl replace -f -` with the
manifest on standard input, the way the YAML route already applies one - which is
also what keeps the value out of argv, out of the command preview and out of the
log. The `resourceVersion` now travels inside the object instead of as a JSON
Patch `test`, so a concurrent write is still refused rather than silently won.

**A conflict says what happened.** Every kubectl line containing "secret" is
redacted, and the message about a modified object names the resource - so the one
sentence that explained the failure was replaced by `[redacted sensitive line]`.
The classifier reads the raw output, names it `CONFLICT`, and the route turns it
into 409 with a sentence a person can act on. A failed update is now written to
the audit log, which recorded only successes before.

Gateway tests: 174, up from 173.

## 2.24.0 - A release you can be handed, rather than one you have to come and fetch

No route changes. Node-only ownership stays at Node 59 / Python 0.

**There had never been a release here.** The last tag is `v2.0.0-beta.1`, every
build since was carried off the machine that made it, and the application had no
way to learn that a newer version existed. A `v*` tag now runs
`.github/workflows/release.yml`: a guard job checks the release contract and the
tag against the version without installing anything, three runners package the
platforms with the same scripts a build by hand uses, and one last job assembles
a single draft. electron-builder is never allowed to upload for itself - it
looks a release up by tag, a draft has no published tag, and every publish that
asks is told there is none and creates a draft of its own.

**About knows when it is out of date.** Nothing downloads unasked. The Windows
portable build and an unsigned macOS build are told what exists and pointed at
the release page, because neither can replace itself; the second is asked of
`codesign` at runtime rather than assumed, so it corrects itself the day a
certificate is configured. Windows gains an NSIS installer beside the portable
executable, named without spaces, because the name is also a URL.

**Three things had never worked, and nothing could have known.** An unsigned
arm64 macOS bundle is refused by the kernel and reported as a damaged download -
invisible while the DMG was carried by hand from the machine that built it. The
Linux package had never been built at all: electron-builder names the executable
after the npm package, and this one is scoped. And the Windows builder died on a
diagnostic, because PowerShell turns a native command's redirected stderr into a
terminating error and Node writes a warning while answering the question
correctly. All three were found by packaging on a machine that had never built
KubeDeck before.

The contract grew to match: the tag against the version, the `publish` block
without which no update metadata is written at all, `--publish never` in every
packaging script, no whitespace in any artifact name, and `latest*.yml` in the
payload. Verify now runs on every branch.

Release notes: [docs/releases/RELEASE_NOTES_2.24.0.md](./docs/releases/RELEASE_NOTES_2.24.0.md)

## 2.23.7 - The selection that was never the editor's, and 173 rules that were not needed

No route changes. Node-only ownership stays at Node 59 / Python 0.

**The editor's selection was never the colour this repository chose.** Reported
from a screenshot on 2.23.6: text selected in the YAML editor is still washed
out. It was, and 2.23.4 - which announced this as fixed - changed a value that
never applied. CodeMirror's own base theme carries
`&light.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground`,
five classes once `&light` resolves; the editor's rule was three. The base theme
won and painted `#d7d4f0`, a pale lilac, over syntax colours - since 2.15.0.

The theme here is declared without `{ dark: true }`, which is why the light half
of a bundled theme applies in every one of the application's themes. Switching
that was the wrong lever - `&dark` is `#233`, also not the accent. The selectors
are raised instead.

The test that mattered does not measure a colour. It reads CodeMirror's base
theme out of node_modules, computes the specificity of every selection rule on
both sides, and asserts the editor's outranks all of them. The contrast test
beside it had measured the colour the file declares and passed throughout: a
value declared is not a value seen.

**The accent stopped doing two jobs.** `--primary` was a text colour in five
places - the `+N` node-label chip, the control-plane chip, the `is-info`
condition, a code span in Related, the tick in a themed select - where it
measured 2.12 to 2.60 on a panel in every dark theme against a standard of 4.5.
A filled button needs an accent dark enough for white on it; a chip needs one
light enough to read on a panel. `--primary-text` is the second token: each
theme keeps its hue and saturation, only lightness is raised, and every theme now
clears 4.6 on all five surfaces a chip sits on.

**Every surface that puts a colour on a colour is now measured.** Status badges,
focus rings, table rows, the terminal selection, disabled controls: six groups,
each held to the standard that applies to it, with the judgement of which
standard written down rather than inferred. A disabled control is exempt by WCAG
- looking unavailable is its job - so it is held by a floor instead.

**173 `!important` are gone, and each removal was proved.** 227 in the
stylesheets, 54 now, with the lint:css ratchet from 114 to zero.
`scripts/css-computed.cjs` resolves what every selector in every theme ends up
with, so a removal can be checked rather than risked: drawer-controls.css 119 to
28, related-panel.css 92 to 17, terminal.css 14 to 7. The 54 that stay are either
on `:hover`, `:focus` and `:active` rules, which no such check can reach, or
genuinely load-bearing and commented where they sit.

Three checks in this repository turned out to be unable to fail, and all three
were fixed here. The cascade ratchet looked for `/*` in a copy of the file where
comments had already been blanked, so no `!important` could ever count as
documented and "114" was simply every low-specificity flag. The literal-colour
guard read comments as declarations. And the editor's own contrast test measured
a declared value rather than the winning one, which is how the selection shipped
broken through a release that fixed it.

Renderer suite is 232 tests, up from 224. Gateway is 170, unchanged. No product
behaviour changed by the `!important` work: the resolved values were diffed
against the previous state at every step and none moved.

## 2.23.6 - Section A, and a button that can be read

No route changes. Node-only ownership stays at Node 59 / Python 0. The only
product change is nine hex values.

**Section A of docs/unseen-defects-plan.md is done.** It began with 55 tests that
read the source as text and matched regular expressions against it - marked
`grep contract` in the code since 2.20.3, with a comment saying plainly what that
costs: they break on a rename and pass through a real regression. Three defects
found in released code this week had all walked past them.

Nine slices later there are 40, and 224 renderer tests instead of 146. Nine new
files mount components and click on them; two more were extended. The LLM tab's
privacy promise is checked against the request that leaves it rather than against
the spelling of a call. The Secret confirmation is checked by revealing a real
value and reading everything the dialog renders. Menus open and close, arrows
walk and wrap, a context menu cannot be left stranded, the terminal palette is
built from the real stylesheet in a real document, a usage bar measures against
the right baseline, workspace tabs keep the drawer where it is, and a background
poll cannot quietly rewrite the namespaces a person chose.

Seventy-six mutations of the product source were made and reverted across those
slices, each caught by the right test and by no other. A test nobody has seen
fail does not count as written, and that rule is in the plan.

**Every one of the 40 that stay now says why.** Five kinds of reason, all of them
about what a behavioural test cannot reach: layout and cascade, which jsdom has
neither of; an absence, which leaves nothing to render; work that is avoided,
which produces the same DOM; what cannot be mounted, like xterm without a canvas
or the Electron main process; and wiring in App.tsx, which would mean standing up
the whole application. Six more in `release-surface` were reclassified rather
than annotated: they hold properties of a release - no Python runtime in the
package, no bundled kubectl - and were never this debt.

**The button.** Widening the theme contract from one theme to seven found that
white text on the primary button missed WCAG AA in five of them, worst on hover:
nord 2.69:1, forest 3.14, mocha 3.22, plum 3.57, midnight 4.45. It is the most
visible control in the application. `--primary` and `--primary-hover` are
darkened in nord, forest, mocha and plum, and `--primary-hover` in midnight;
lightness only, so each accent keeps its hue and a theme still looks like itself.
All seven now sit between 5.50 and 5.63 idle, 4.61 and 7.07 on hover.

Darkening the accent also darkens the few places that use it as a text colour -
the `+N` chip, the control-plane chip, the `is-info` condition - which now sit
where midnight and graphite have sat all along. None of them met AA before
either. Recorded as open in section B of the plan and called out for the manual
pass.

Two harness faults were fixed where the harness is defined: a DOM node handed to
an assertion made a failing run hang for thirty-five seconds and report the file
rather than the assertion, and a view unmounted only at the end of a test stayed
mounted whenever an assertion threw.

Renderer suite is 224 tests, up from 146. Gateway is 170, unchanged.

## 2.23.5 - Tests that click on the application instead of reading it

No route changes. No product code changed at all. Node-only ownership stays at
Node 59 / Python 0.

Three defects were found in released code this week, each visible to anyone using
the application and to no test: a separator that had been mojibake since 2.20, an
editor selection that took the text with it since 2.15, and a Related card that
hid its own subtitle whenever the mouse passed over it. The reason none of them
was caught is the subject of this release.

A large part of the suite does not run the application. It reads the source as
text and matches regular expressions against it - the repository has called those
`grep contract` in every one of them since 2.20.3, with a comment saying plainly
what it costs: they break on a rename and pass through a real regression. There
were 51.

2.22.8 brought in jsdom and `tests/helpers/dom.cjs`, which mounts a real component
in a real document. This release uses it: eight of those contracts become 46
tests that render the thing and click on it.

**The LLM tab.** Its privacy promise - no log line reaches a third-party model -
was `assert.doesNotMatch(source, /logs\s*:/)` over one file. Now nothing whose
name mentions logs may be called at all, and the payload's key set is pinned, so
a part added later cannot arrive unnoticed.

**The Secret tab.** That the confirmation dialog never shows a decoded value was
a search for a sentence and for two spellings of a JSX expression. Now a real
value is revealed, the dialog is opened, and everything it renders is read.

**The themed select, the anchored popover, the cluster rail.** Menus open, Escape
closes them, a press outside dismisses and a press inside does not, arrows walk
and wrap, and a context menu cannot be left stranded over the rail.

**The pod usage bars.** Which baseline a bar measures against was proved by
comparing where two strings appear in the file - source order, which is not
precedence. Now four kinds of pod are rendered and read.

Every one of the 46 was shown failing on the defect it exists for: 38 mutations
of the product source, each caught by the right test and by no other. That rule
is written into docs/unseen-defects-plan.md, which lays out the rest of this
work: a test nobody has seen fail does not count as written.

What could not be converted honestly is now marked with the reason it stays.
Layout and colour need a cascade jsdom has not. Work that is avoided has no
output: a table that recomputes its rows quadratically renders the same rows, and
`React.memo` changes how often a render runs, never what it produces. The absence
of a duplicated effect is a property of the source, because two working copies
behave exactly like one.

One marker was wrong and is gone: a test of selection pruning was labelled a grep
contract while loading the hook and calling it. A sweep found no others.

Two harness faults came out of writing these and are fixed where the harness is
defined. `assert.equal(view.first(".x"), null)` hands a live DOM node to the
reporter, which serialises the whole node: a failing test hung for thirty-five
seconds and was killed, naming the file rather than the assertion. And a view
unmounted at the end of a test is not unmounted when an assertion throws, which
leaves a requestAnimationFrame alive and the run hanging.

Renderer suite is 193 tests, up from 146. Gateway is 170, unchanged.

## 2.23.4 - A highlight stops taking the words underneath it

No route changes. Node-only ownership stays at Node 59 / Python 0.

The manifest editor paints three things behind text: the selection, a search
match, and the one match the arrows are standing on. All three were laid on far
too thick, and the selection was the worst of them.

**Selected text.** Since 2.15.0 the selection has been the theme accent at 70%.
Property names are painted in `--focus-ring`, which every theme derives from the
same accent as `--primary-border`, so a selected key was very nearly the colour
of its own highlight: 2.1:1 in plum, 2.0:1 in graphite, against 7-9:1 on the bare
background. Comments fell to 1.2:1. Across all seven themes a selection took away
between two thirds and four fifths of the contrast of everything under it.

Nobody saw it for eight releases because until 2.16.0 a search match *was* a
selection, and that was the only selection most readers ever made. 2.16.0 moved
matches onto their own decoration to stop Enter deleting the found text, and left
the selection colour behind with no one looking at it. It is now 30%: no token
keeps less than half its bare contrast, and the selection still reads at 1.44:1
or better against the editor background.

**The found match.** The current match was the warning accent at 85%, leaving a
matched number at 1.65:1 - the occurrence being stepped to was the hardest thing
on the page to read. Those values came from the log viewer, where they are safe
for a reason that does not carry over: a log line is one colour and `.log-line
mark` repaints the text it covers, so no wash can cost it anything. In the editor
the text keeps its syntax colours and nothing repaints them. Matches are now 25%
and the current one 45%; the outline rather than the fill is what picks the
current one out, so the smaller gap costs nothing. The log viewer is unchanged.

**The rule, not the numbers.** One test reads the token and the alpha of every
background the editor paints behind text, walks all seven themes in `tokens.css`,
composites each background over `--code-bg`, and asserts that each of the six
painted inks keeps at least 45% of its bare contrast and never falls below
2.3:1 - and that the current match stays thicker than the rest. It was checked
against the three regressions it exists for and rejects all three.

Renderer suite is 146 tests, up from 145. Gateway is 170, unchanged.

## 2.23.3 - Two things the reader could see, and the gap that let one of them ship

No route changes. Node-only ownership stays at Node 59 / Python 0.

Both fixes here are things a person looking at the screen would have noticed and
no test could. That is the actual subject of this release.

**The command palette separates its subtitles with a dot again.** Since 2.20 the
middle dot in every palette subtitle has been `Р’В·` - "CRD Р’В· apps", "Pods Р’В·
kube-system", and the same on every global search result. When the palette was
extracted from App.tsx in 589ba88 the character (C2 B7) was read as CP1251 on the
way out and again on the way back, and each pass turned one character into two
more. Nothing could have caught it: the file is valid UTF-8 either way, the
strings type-check either way, and no test read a subtitle. It was visible only
to a person opening the palette, and it stayed visible for three releases.

So the guard is not for that file. A contract test now walks the whole source
tree for the sequences UTF-8 punctuation turns into when it is read through the
wrong codepage. None of them is text anyone would type, and the tree is clean of
them, which is what makes their absence something a test can hold.

**A log search jump moves across the pane as well as down it.** Log lines are not
wrapped, so the column an occurrence sits in is as much a part of where it is as
the row. Stepping between matches only ever moved rows, so a match a thousand
pixels past the right edge stayed off screen and the pane looked like the jump
had done nothing. The scroll is now worked out per axis: down the pane the match
is centred, across it the match is pulled in only when it is off the edge, and
then far enough that the text around it comes too. A match already on screen
keeps the column the reader chose, so walking a column of matches does not
shuffle the log sideways at every step.

**One Service is walked from the normalizer to the addresses it becomes.** The
two halves were only ever tested apart, against hand-written expectations on
either side, with a field name between them that neither test owned. Renaming it
on one side would have left both suites green and the drawer showing a bare host
and "the Service declares no ports" - the same shape of gap that let the palette
ship broken. The test now walks one ClusterIP Service through the normalizer, the
JSON round trip the list route performs, and into the addresses built from what
survives.

`npm run format:check` also stopped failing on configuration: Biome walked into
`.claude/worktrees`, found a checkout of this project carrying its own
`biome.json`, and refused to run at all rather than report on any file.

Renderer suite is 145 tests, up from 142. Gateway is 170, unchanged.

## 2.23.2 - The cluster smoke follows a pod and compares itself to a baseline

No product code changed. Node-only ownership stays at Node 59 / Python 0.

`npm run smoke:cluster` now exercises the route 2.23.0 added: it opens the log
stream, checks it names the pod it is following, waits a second and a half for
whatever the pod writes, and asserts that what arrived was a handful of messages
rather than a poll - then closes it and checks nothing is left running. On a k3s
cluster that is nineteen lines in two messages, which is the batching doing what
it was built for.

`KUBEDECK_SMOKE_BASELINE=<report.md>` reads an earlier report - its own Markdown
table, no second format - and prints a delta beside every step, listing at the
end any step that got both materially slower and slower by more than 100ms. It
does not fail the run for a slow step: a real cluster is not a benchmark rig, and
a build that fails because somebody else was deploying at the time is a build
nobody trusts.

## 2.23.1 - A large page keeps only the rows near the viewport in the DOM

No route changes. Node-only ownership stays at Node 59 / Python 0.

The page size selector offers 50 to 2000 rows, and every row was real DOM: a
dozen cells, each a formatted component. At 2000 rows that is around 24 000
elements built on load, laid out on every resize and walked on every paint.
Picking a large page made the table sluggish in a way the row memoization of
2.22.6 could not fix - that stops rows being rebuilt, not being there. It was
deferred twice, in the 2.10.3 audit and again in the 2.22.x pass, for needing a
dependency or a rewrite; it needed neither.

Above 200 rows on a page - the default, which still renders whole - the table now
renders the rows near the viewport plus a dozen above and below, and holds the
rest as two spacer rows whose height is exactly what the missing rows would
occupy. The scrollbar, the page size, the row count and keyboard scrolling mean
what they meant before.

The row height is measured rather than assumed, because a nodes table with two
lines of usage in a cell is taller than a pods table, and a change under a pixel
is ignored. The viewport is read once per animation frame, since a wheel gesture
fires scroll events far faster than the table can usefully re-render. Below the
threshold the code path is the one it always was. Renderer suite is 142 tests.

## 2.23.0 - Following a pod's logs is a stream, not a poll

One new WebSocket route. Node-only ownership moves to Node 59 / Python 0.

With follow on, the Logs tab re-ran `kubectl logs --tail=500` every three seconds
and transferred the whole tail again, whatever had changed: twenty kubectl
processes a minute per open tab, to deliver the same five hundred lines over and
over, and a line written just after a poll waited up to three seconds to appear.
The HTTP endpoint refused `follow` outright, saying KubeDeck used bounded polling
for it - this release is that decision changing.

`WS /clusters/{cluster_id}/pods/{namespace}/{name}/logs/stream` holds one
`kubectl logs -f` for as long as the tab is open and sends lines as the pod
writes them. Both sides batch - the server flushes at most every 120ms, the tab
appends at most every 60ms - so a pod logging a thousand lines a second is a
handful of frames rather than a thousand. Up to 5000 lines are held for a client
that cannot keep up, and beyond that the oldest are dropped with a note saying
how many, because a tail is worth more than a gap. When the pod is deleted or the
container exits, kubectl exits and the stream says so instead of quietly
stopping. A dropped socket is retried once a second while follow is on; turning
it off, closing the drawer or disconnecting the cluster stops the stream and the
kubectl behind it.

The bounded HTTP route is unchanged and still serves the first load, the full
download and deployment logs, which read many pods at once. An open stream is
deliberately not counted in the disconnect confirmation next to terminals and
port-forwards: it carries no state a person can lose, and it is stopped either
way. Gateway suite is 170 tests.

## 2.22.8 - The renderer can be tested by clicking on it

No product code changed. Node-only ownership stays at Node 58 / Python 0.

A large part of what the renderer promises was checked by reading its own source
and matching a regular expression. The tests say so themselves - `grep contract:
asserts on source text, not behaviour` - and they do the two things you would
expect: they break when something is renamed, and they pass while a real
regression walks through. Whether a click opens a row, whether a selection
survives a refresh, whether a refresh tick steps aside for the walk already
running: none of it was actually exercised.

`jsdom` joins the dev dependencies, with a small harness that mounts a real
renderer component using the project's own React and lets a test click, type,
toggle and re-render it. Eleven behavioural tests come with it: eight for the
resource table - rows and cells, click to open and double click to pin, the
namespace pill doing neither, selection driving the bulk action, a refresh
keeping the selection and dropping only the rows that are gone, the filter and
its empty state, sorting - and three for the Problems panel, including the tick
that steps aside for a walk in progress (2.22.1) and the abort on leaving
(2.22.0), both of which were grep contracts until now.

Two things are written into the harness because they cost an hour to find:
`react-dom` decides at import time whether it has a DOM, and one loaded without
a document never delivers a change event again; and `act` must not be handed a
callback that returns a promise it was not meant to adopt, or the state update
that follows is silently swallowed.

jsdom is not bundled, not packaged and not shipped: `npm audit --omit=dev` stays
at zero. Renderer suite is 138 tests.

## 2.22.7 - A release can be checked against a real cluster

No product code changed. Node-only ownership stays at Node 58 / Python 0.

The 2.22.x pass shipped seven releases through the hot paths, and every number
behind them came from a fixture: a fake kubectl that answers instantly, or a
benchmark over invented rows. `npm run smoke:cluster` runs the built gateway
against a real cluster instead - it opens the cluster, loads the lists a table
loads, walks Problems and Overview, runs two searches, opens the related-resources
fan-out and a pod's YAML, abandons a request mid-flight, and starts and stops a
watch, asserting the shapes the UI depends on and timing every step.

It is read-only: GETs, the cluster open, and one watch that it stops again.
Nothing is applied, deleted, scaled, restarted or exec'd, and the kubeconfig is
copied into a temporary app-data root that is removed at the end, so the
application's own configuration is never touched. Without
`KUBEDECK_SMOKE_KUBECONFIG` the script explains itself and exits 0, so CI is
unaffected; `KUBEDECK_SMOKE_REPORT` writes the timing table as Markdown.

Its first run against a k3s cluster measured 2.22.1 for real: Problems takes
229ms when it has to read the cluster and 3ms when Overview has just read the
same lists. Every check passed, including that an abandoned request leaves no
failure in the log and the gateway answers normally afterwards.

CI also runs `verify:release` now, as a second step after `npm run verify`. Until
now the release contract - the same version in six files, release notes and a
regression checklist that exist and mention it - was only ever checked on the
machine doing the release.

## 2.22.6 - The table stops rebuilding every row for changes that touched none of them

No route changes, no API change. Node-only ownership stays at Node 58 / Python 0.
Last of the 2.22.x performance pass.

Two things, both in the renderer. The effect that prunes the selection when rows
are replaced returned a new Set unconditionally - including the usual case of
nothing being selected, where there is nothing to prune - and React cannot skip a
state update whose value is a new object, so every refresh rendered the table
twice. And none of the row markup was memoized: a page is 200 rows of a dozen
cells by default, and dragging a column edge (state on every mouse move), ticking
one checkbox, or a usage refresh that touched three pods rebuilt all 2400 cells.

`pruneSelection` now returns the selection it was given when nothing was removed,
so React drops the update. Rows are a memoized component; the obstacle to that
was the handlers, since the table is handed fresh arrow functions on every render
of the application, so they go through a ref and what a row sees never changes
identity while the callbacks behind it stay current.

A column drag now rebuilds no rows at all, a checkbox rebuilds one, and a usage
refresh rebuilds only the pods whose usage moved - `applyPodUsage` already
returned the same row object for the rest, and the memo is what makes that
visible. A list reload with new data still rebuilds everything, which it must.
Renderer suite is 127 tests.

## 2.22.5 - Normalizing a list stops paying for a collator per label comparison

No route changes, no API change, identical rows. Node-only ownership stays at
Node 58 / Python 0.

`meta()` builds `labelsText` for every row of every list - it is what the labels
column shows and what the table filter searches - and sorted the keys with
`String.prototype.localeCompare`, which builds a collator behind every single
comparison. Three thousand pods with eight labels each is tens of thousands of
them, on every refresh, on the main process.

Each key is now lowercased once and the comparison runs on those, with ties - the
same key in two cases - broken the way the collator broke them, lowercase before
uppercase. That tie-break is the one case where a plain `<` would have reordered
the text, moving a capitalized key such as `Environment` to the front of the
cell; keeping it costs about a millisecond per 3000 rows and is worth it.

Measured against the built normalizer with 3000 pods: `normalizeResourceItems`
went from 15.75ms to 12.66ms, the label sort itself from 6.43ms to 3.56ms, and
the rows the two builds produce are byte-for-byte identical. The same call in
`normalizers/node.ts` is left alone on purpose - it runs per node, of which a
cluster has tens - and now says so in the code. Gateway suite is 166 tests.

## 2.22.4 - Global Search stops normalizing what it is about to throw away

No route changes, no API change, identical results. Node-only ownership stays at
Node 58 / Python 0.

`rankRawItems` normalized every raw object it was handed - for pods a full
`podSummary`: containers, restart diagnostics, ports, sorted labels - and only
then asked whether the query matched it at all. On a cluster-wide search that is
the cost of a whole pod list, repeated for every resource kind in the fan-out, to
keep at most a few rows. The scoring then lowercased the same text repeatedly and
joined every field into one multi-kilobyte haystack per item.

An item is now ruled out from the raw object, before any normalization, and the
text behind that decision is reused by the scoring that follows, so a matching
item serializes its labels, annotations, status and spec exactly once. The one
thing a summary can add to that text is `kind` - a CRD reports the kind it
defines rather than "CustomResourceDefinition", and a normalizer supplies a
static kind for a list entry that carries none - so the rule-out offers every
candidate; an extra candidate can only produce a false positive, which the real
scoring drops, and can never hide a match. Each field is also lowercased once,
and the haystack is no longer joined at all: a token never contains whitespace,
so a token found in the join must lie inside a single field.

400 pods, limit 40: a query matching nothing went from 2.94ms to 0.97ms, one
matching ~8% from 0.96ms to 0.68ms, and one matching everything from 0.35ms to
0.41ms - the 40 items that do match build their field text twice, which is
bounded by the limit. Results were compared row by row between the two builds
over 56 resource/query combinations and are byte-for-byte identical. Gateway
suite is 165 tests.

## 2.22.3 - Preparing a kubectl command stops reading two files from disk

No route changes, no API change. Node-only ownership stays at Node 58 / Python 0.

Every kubectl invocation goes through `clusterCommand()`, and every one of them
read `config.json` (plus `JSON.parse` and a full normalize) to find one cluster's
kubeconfig path, read the kubeconfig itself to find the API server host for
`NO_PROXY`, and copied the whole of `process.env` to hold two proxy variables -
`process.env` being a native accessor rather than a plain object, that copy was
the most expensive of the three. All synchronous, on the thread that also serves
the gateway and parses watch events, and it adds up wherever commands fan out: a
60-node table warms one kubelet request per node and the renderer then asks for
each node again, so it was paid 120 times.

Both reads are now cached and validated against the modification time and size of
the file behind them. The config cache is dropped by `save()`, which covers this
process, while the stamp covers a second instance or a hand-edited file; callers
still get their own copy, because the cluster mutations write into what `load()`
returns before saving it. The environment is kept per kubeconfig path and rebuilt
when that file changes, appears or disappears, or when the proxy settings of the
process itself change.

Measured against the built modules with a real `ConfigStore`: `clusterCommand()`
went from 0.342ms to 0.014ms, and the 120 commands behind a 60-node table from
41ms of blocking setup to 1.7ms. Gateway suite is 162 tests.

## 2.22.2 - The usage sampler stops rebuilding every bucket array

No route changes, no API change. Node-only ownership stays at Node 58 / Python 0.

`UsageHistoryStore.record()` ends with `prune()`, and the sampler calls it every
fifteen seconds for every connected cluster. `prune()` walked all series - up to
2000 - and rebuilt both bucket arrays of each with `.filter()`: 4000 new arrays
per tick, to usually drop nothing, since the coarse grid only expires something
once every five minutes.

Both grids are already sorted, because `addSample` only ever touches the last
bucket, so everything expired sits at the front and the first element answers
whether there is anything to drop at all. Measured against the built store with
2000 series and both grids full, one tick reporting all 2000 pods went from
33.7ms to 1.4ms on average (`prune()` itself from about 33ms to 0.85ms); what
remains is the ingest the tick exists for. The saving is per connected cluster.

Retention is unchanged: the same buckets expire at the same times, and a series
whose coarse grid empties is still removed. Gateway suite is 160 tests.

## 2.22.1 - Overview and Problems stop reading the whole event stream

No route changes. Node-only ownership stays at Node 58 / Python 0.

Both panels answer by walking the cluster - nine cluster-wide `kubectl get` calls
for Overview, five for Problems - on a ten-second timer. Among them was
`get events -A -o json`, the largest list most clusters have, of which the
problem engine keeps only the Warning entries and drops the rest. Everything else
was read from the API server, transferred, parsed and normalized for nothing.
Both routes now ask for `--field-selector type=Warning`, so the filtering happens
where the events are.

Overview also started all nine lists at once, on top of the per-node kubelet
requests its node source fans out - a burst of kubectl processes every ten
seconds. It now runs three at a time, which the answer is no slower for: it is
bounded by the API server either way.

The five kinds Problems reads are all among the nine Overview reads, and only one
panel is on screen at a time, so switching between them used to repeat the same
lists from scratch. A short shared cache - five seconds, well under the
ten-second minimum refresh interval - lets the second reader use what the first
already fetched, while a panel's own interval still reads the cluster afresh.
In-flight requests are deliberately not shared: each carries the abort signal of
the client that asked for it.

Finally, a silent refresh no longer aborts the walk already running. On a cluster
slower than the refresh interval, every tick used to abort the previous walk and
start another, so a panel could restart forever without ever showing a result.
Renderer suite is 125 tests, gateway 159.

## 2.22.0 - A request the client walked away from stops

No route changes. Node-only ownership stays at Node 58 / Python 0.

The renderer cancels requests constantly: switching a resource tab, namespace or
cluster aborts the list load still running, every keystroke in the command
palette aborts the previous global search, and closing a drawer abandons the
related-resources fan-out behind it. The backend never knew. No route listened
for the connection closing, so the fetch went away and the work did not - the
kubectl processes behind it read their output to the end, parsed it, normalized
it and serialized a response nobody could read. Clicking through five kinds in
the resource tree left five full cluster-wide list loads running against the API
server; typing a twelve-character query left several search fan-outs running at
once, each to be discarded.

The connection closing before an answer was written is now an AbortSignal, and it
is threaded into the five routes that fan out: resource lists (with their
readiness probe and `kubectl top` companion), global search, problems, overview
and related resources. `KubectlRunner` has been able to kill its process on a
signal since 2.13; it simply was never given one.

A cancelled command is not a failure: it is kept out of the log and out of the
error surface, and it no longer clears the resource cache - dropping cached
snapshots because of a probe nobody was waiting for would have made every
abandoned request cost the next reader a full reload. Search folds the client
into the same controller its 12-second total timeout already used, so the sources
still queued never start. Shared caches deliberately keep no signal:
`api-resources` discovery and the per-node disk readings are shared through TTL
caches and in-flight deduplication, and one abandoned drawer must not throw away
what other callers are waiting on - the same reasoning that already applied to
the usage sampler.

`writeJson` and `writeError` now return early on a response that has already
ended or been destroyed. Gateway suite is 157 tests.

## 2.21.1 - The start screen leaves when the first table has rows

No route changes. Node-only ownership stays at Node 58 / Python 0.

2.21.0 ended the boot screen when the last cluster finished opening. That is the
last thing the hook owning the start does, but not the last thing that has to
happen before the window is usable: the first resource table is loaded afterwards
from an effect that hook cannot see, and until its rows arrive the application is
an empty shell. Measured on a warm start, the screen handed over at 750ms and the
rows arrived at 1060ms - and on a cluster with real load that gap is seconds, not
300ms. The blank wait the screen was built to replace was simply moved to the end
of it.

There is now a sixth stage, Resources, reported by `useResourceLoader` with the
kind it is fetching, and the screen ends when those rows land - measured again
afterwards, within a millisecond of them.

The hook that opens the cluster cannot begin that stage, because it does not know
whether a load is coming, only that one would begin within a moment. So it no
longer ends the screen at all: it asks for the screen to end once nothing is in
flight, with 600ms of grace against a measured 96ms gap. A load that begins
inside the grace period holds the screen open until it finishes; a section that
loads no table - Overview, Settings, no clusters configured - lets it go at the
end of the grace period.

Stage weights were re-cut for six stages, and `complete` no longer overwrites a
stage that has already failed, which matters now that the loader reports both.
Renderer suite is 124 tests.

## 2.21.0 - The window opens first and says what it is waiting for

New start-up screen. No route changes. Node-only ownership stays at Node 58 /
Python 0.

Starting KubeDeck used to show nothing at all and then everything. The gateway
was started and waited for before the window was even created; the window then
sat empty through the renderer bundle, `config.json`, `kubectl version` and the
reopening of the last cluster - which, on a cluster that is slow or gone, is
where the entire wait lives. A start that took four seconds and a start that had
hung looked exactly alike.

The window now opens immediately, alongside the gateway rather than after it, and
paints a boot screen with a progress bar and the five stages the start is made
of: interface, local gateway, settings, kubectl, cluster - each with what it is
loading and, for the cluster, which one.

The bar follows the work rather than a timer: a stage fills its own share and
stops at 92% of it until the work behind it reports back. Each start is measured
and stored, so the next one sizes its stages by what actually took time and can
say how long is left; the first start shows no estimate, having nothing honest to
base one on. The screen can always be dismissed - a button after three seconds,
and an automatic hand-over twenty seconds after the interface is up - so an
unreachable cluster cannot hold the window. A stage that fails turns red and
carries its error, then steps aside for the application's own error surface.

Two things fall out of the new order. `kubedeck:getBackendAuth` now awaits the
gateway's address instead of handing back an empty one, which is what makes an
early window safe. And `BrowserWindow` no longer paints a fixed `#101317` before
the page exists - it reads the stored theme and uses that theme's background, so
the Light theme no longer opens with a dark flash.

The screen is a plain script in `renderer/public/`, not part of the bundle: the
longest stage it reports is that bundle loading. It therefore repeats seven theme
backgrounds and a two-language dictionary, and `tests/boot-screen.contract.test.cjs`
(8 tests) fails if either drifts from the sources they were copied from. Renderer
suite is 123 tests; the gateway suite is unchanged at 154.

## 2.20.11 - Closing the refactor plan out against itself

Tests and documentation only. `apps/desktop/src` is byte-identical to 2.20.10.
No route changes. Node-only ownership stays at Node 58 / Python 0.

`docs/file-structure-refactor-plan.md` ran for eight sections and eleven
releases. Read back against the tree afterwards, four of its claims were not
true. Three were documentation; one was real and self-inflicted.

Section C (2.20.3) split the renderer test junk drawer and set a criterion: no
test file over 700 lines. Four releases later `node-ssh.contract.test.cjs` was
849 - because section G and 2.20.10 appended tests to it. It had been 674 when
section C measured it, comfortably under, so nobody looked again. A criterion
that lives in a plan rather than in a gate breaks quietly, and this one did.

It is four files now: `tests/helpers/ssh.cjs` (307, the fake ssh2 client and
channel, the gateway wired to them, the websocket helpers),
`node-ssh-host-keys.contract.test.cjs` (241, the prompt, the decisions, a
changed key, the jump host checked separately, the known-hosts store),
`ssh-payload.contract.test.cjs` (206, the connect message and every field
limit - pure, no gateway, no fakes) and `node-ssh.contract.test.cjs` (142, the
session itself). Same 154 gateway tests, none rewritten.

The documentation ones: `ssh/nodeSshWebSocket.ts` at 704 lines had its
justification in section G but was missing from the exceptions section the
programme criterion pointed at; `resource-lists.contract.test.cjs` (798) and
`llm.contract.test.cjs` (794) had the same gap; and the "Автоматический gate"
block was seven unticked checkboxes that read like seven undone tasks rather
than the template it was. All three are fixed, and the programme criterion now
says plainly what was achieved and what was not instead of restating targets two
sections had already recorded as unreachable.

Left open deliberately, and marked as such: the manual regression passes for
sections B and H, and expressing precedence by specificity instead of
`!important` in `drawer-controls.css` and `related-panel.css`, which needs the
running application rather than analysis.

## 2.20.10 - An SSH port that cannot work is refused, not quietly replaced

No user-visible change. No route changes. Node-only ownership stays at Node 58 /
Python 0.

The SSH connect validator read `Number(value || 22)`. Zero is falsy, so a
message asking for port 0 was read as one that had not asked for a port at all,
silently became 22, and connected there - the same for the jump host. Nothing in
the application could reach it, because the SSH form does `Number(port) || 22`
before sending, and that is exactly why it survived: unreachable, therefore
invisible. But a validator that substitutes a value for one it was given is not
validating, and this module is the boundary in front of `ssh2`.

"Not given" and "given and cannot work" are now two cases. A message that omits
the port or sends an empty one still gets 22. One asking for `0`, `-1`, `70000`,
`22.5` or `"ssh"` is refused with `INVALID_SSH_PORT`, which is what the last four
already did. `normalizeConnection` was also doing `payload[portField] || 22`
before handing the value over, which would have defeated the check it just
gained; that is gone too.

Nothing behaves differently, since the form still defaults an empty Port field
on the way out. The change is worth having anyway: the next thing to talk to this
websocket - a test, a script, a future feature building the payload itself - gets
told when its port is wrong instead of being connected somewhere else.

Ten assertions cover the two cases, including that a numeric string like "2200"
still works, since a port arrives from a text field as a string.

## 2.20.9 - A node's disk percentage stops being worked out twice

No route changes. Node-only ownership stays at Node 58 / Python 0.

The resource table shows how full a node's disk is using `diskUsagePercent`,
which the main process calculates while reading the node's metrics. The resource
Summary showed the same bar and calculated the number again - from
`row.diskUsage` and `row.diskAllocatable`, which are **display strings**.
`"31.38 GiB"` is a number the main process formatted for a person to read, and
the Summary took it apart again with a regex to get the number back. A value
went number → string → number, across the process boundary, to compute a result
that already existed one field away.

Two problems with that, one of which nearly happened. The percentage was derived
from a rounded value - `31.38 GiB` has lost everything past two decimals. And
the format was load-bearing without saying so: while consolidating the quantity
formatters in 2.20.7, that exact string was a candidate for a new unit spelling
or a thousands separator, either of which would have made the regex miss and the
Summary's disk bar quietly lose its percentage. It was caught then and written
down; this is the fix.

The Summary now uses `row.diskUsagePercent` - the number the main process
already worked out, and the same one the table shows, so the two views cannot
disagree. Only when the probe returned a usage without a capacity does it fall
back and divide, and then from `diskUsageRaw`, `diskObservedCapacityRaw` and
`diskAllocatableRaw`: raw numbers and a Kubernetes quantity, which is a defined
format, rather than something KubeDeck printed for a human. The regex over the
display string is gone.

On a node where the probe returned a capacity - the normal case - nothing
changes, because the two calculations already agreed. Where it did not, the
percentage is now computed from the unrounded allocatable; expect a percentage
point of difference at most.

Nine assertions cover it directly, which was not possible before: the function
lived inside the React tree and was only reachable through it.

## 2.20.8 - The button cascade loses its keystone, and a dead rule comes back

One visible change. No route changes. Node-only ownership stays at Node 58 /
Python 0.

`layout.css` declared `.primary { background: var(--primary) !important }` -
`!important` on a selector with a specificity of 100, the weakest kind of rule
there is, beating every stronger one. Anything that wanted a different
primary-button colour could only win it back by carrying `!important` too, and
those could then only settle it between themselves by growing more specific,
which is where selectors like `.pod-drawer .drawer-content
button.primary:not(.danger):not(.danger-button):hover` came from.

What it was breaking: `diagnostics-panels.css` asks for
`.watch-start-form button.primary { background: var(--surface-active) }` at
specificity 201, and lost to the rule at 100. That rule was dead - the Start
watch button in Watch diagnostics has been showing the generic primary blue
instead of the muted colour it asks for. It now shows the right one, and that is
the single visible change here.

Removing the keystone made 52 more declarations dead, and those are gone too:
`!important` in `renderer/styles` goes from 280 to 227. Verified with a cascade
change report - 27 outcomes flipped, 26 of them on pairs of selectors that
cannot land on the same element (a button against the svg inside it,
`.yaml-toolbar` against its own child `.yaml-search-row`, each checked against
the markup), and one real, the fix above.

It stops at 227 rather than under 60 because the remaining ones live in
`drawer-controls.css` (119) and `related-panel.css` (92), both written
`!important`-first: inside them a weak rule routinely beats a strong one, so no
single removal is safe. Untangling them means rewriting both so specificity
carries the intent, and that cannot be done by analysis - it is not statically
provable that two selectors never land on the same element. Those two files need
rewriting against the running application, theme by theme, which is UI work
rather than a refactoring patch, and it is not scheduled.

Holding the line instead: `scripts/css-cascade.cjs`, the one tool from this
refactor that is committed rather than thrown away. `report` says how many
`!important` there are and what each is beating; `report --check` is a ratchet
wired into `npm run verify` as `npm run lint:css`, refusing new `!important` on
selectors weaker than specificity 200 unless a comment says what it overrides
(114 exist without one, and that is the budget); `snapshot`/`diff` compares who
wins across 18211 competing declaration pairs.

`scripts/verify-release.cjs` pins the exact text of the root `verify` script so
the gate cannot be quietly weakened; adding `lint:css` tripped that assertion,
and the expected string is updated in the same commit.

Last of the eight sections in `docs/file-structure-refactor-plan.md`. Two of this
section's targets were not met and are marked as such rather than quietly
dropped.

## 2.20.7 - One quantity formatter, one set of PTY limits, SSH checks of their own

Small display changes, listed below. No route changes. Node-only ownership stays
at Node 58 / Python 0.

The audit that opened this refactor found seven places formatting a CPU or
memory value. There were nine - `resources/metrics.ts` held two, one of which
the first sweep missed entirely - with four different rounding rules and two
spellings of the same unit. They are now `src/shared/formatQuantity.ts`, a new
directory beside `main`, `preload` and `renderer` that both processes use: tsc
emits it to `dist/shared`, vite bundles it. The PTY size limits, declared twice
and already drifted, are `backend/terminal/ptyGeometry.ts`. The pure checks on
an SSH connect message are `backend/ssh/sshPayload.ts`, which takes
`nodeSshWebSocket.ts` from 849 lines to 704 without touching the session class.

Collapsing everything into one shape would have been a mistake, and it nearly
happened. The first pass brought the table's limit label into the common format
- `1500m` became `1.5 cores` - but the table prints that limit next to the
reading itself, which the backend writes in Kubernetes notation. The bar would
have read `403840Ki used · 1.5 cores limit`: one bar, two ways of writing a
quantity. The old format there was not an outlier, it matched its neighbour. So
the shared module carries two formats and the difference now has a name: display
(`31.38 GiB`, `1.5 cores`, `250m`) for what a person reads, and Kubernetes
notation (`403840Ki`, `1500m`, `2`) for what `kubectl top` prints, what the
sampler stores and what the usage column shows.

On screen: the LLM prompt says `31.4 GiB` rather than `31.4Gi`, and `1 core`
rather than `1 cores`; Overview's CPU capacity says `250m` rather than
`250 mCPU`, keeping its thousands separators, and its memory capacity gains TiB
above 1024 GiB; a Secret size says `1 KiB` rather than `1.0 KiB`; node disk and
memory usage carry two decimals at KiB scale instead of one and gain TiB; and
anywhere a value is exactly one core it now says `1 core`. Node SSH adopts the
pod terminal's PTY defaults - 24 rows instead of 30, a floor of 5 instead of 8 -
because nothing explained the difference and nothing depended on it. Deliberately
unchanged: the table's usage column, for the reason above, and the node capacity
columns, where `8.00 GiB` above `31.38 GiB` lines the decimal points up.

Two things found on the way and left alone. SSH port 0 silently becomes 22,
because `payload.port || 22` reads zero as unset - not a hole, but a user who
typed 0 is not told it was ignored; a test records it as it is. And
`ResourceSummary` takes `row.diskAllocatable` - a string the main process
formatted - and picks it apart with a regex to work out a percentage, while
`diskAllocatableRaw` sits in the same row with the number in it. That coupling is
why the two backend formatters could not be changed freely; fixing it changes a
percentage calculation, so it belongs in its own patch.

Twelve new behavioural tests: five on the shared formatter and seven on
`sshPayload`. The renderer suite is at 114, the gateway suite at 153.

Seventh of the sections in `docs/file-structure-refactor-plan.md`.

## 2.20.6 - Internal cleanup: table cells and problem classification get their own files

No behaviour change. No route changes. Node-only ownership stays at Node 58 /
Python 0.

`ResourceTable.tsx` was 629 lines, exactly half of it cells that nothing
outside the table ever used - the table body reached all of them through one
function. It is 327 now, over `resourceTable/UsageCells.tsx` (139),
`resourceTable/rowStatus.ts` (95, the pure helpers), `resourceTable/
StatusCells.tsx` (51) and `resourceTable/formatCell.tsx` (33).
`ProblemsPanel.tsx` was 578 and is 232, over `ProblemsPanelParts.tsx` (215, the
five sub-components) and `problemsModel.ts` (141, the classification).

`formatCell` was meant to stay in the table as its dispatcher, but it dragged
along five imports only it needed; in its own file the cell folder is
self-contained and the table imports one name.

Splitting these broke six tests. Five were repointed at the files their subject
moved to - thirteen source-text assertions have now been edited purely because
code moved. The sixth was replaced: a regex over the table's source asserting
that a container which is merely not ready reads as pending rather than as a
failure is now six calls to `containerTone(...)` with the answers written out.

The pure functions being importable also made room for 16 new behavioural
tests. `problemsModel.ts` gets 10: classification from an explicit category and
from the row's own text, severity ordering, guidance grouping capped at four,
the locator that opens the object a problem is about rather than the event that
reported it, the clipboard diagnostic, row keys, filter deduplication.
`rowStatus.ts` gets 6: which problem a health reason names first, trimming to
the first clause and to 72 characters, container cubes from states and from
bare names, CPU and byte formatting, and the request percentage that rounds but
does not clamp. The renderer suite goes from 93 to 109 tests, and the share
that only greps source text drops from 54% to 46%.

One new test failed first run - the expectation was wrong, not the code:
`problemOpenLocator` builds a stable uid even for a row with no separate
target, because a problem row carries no Kubernetes uid of its own.

Sixth of the sections in `docs/file-structure-refactor-plan.md`.

## 2.20.5 - Internal cleanup: the drawer's tab bodies leave PodDrawer

No behaviour change. No route changes. Node-only ownership stays at Node 58 /
Python 0.

`PodDrawer.tsx` was 551 lines with 17 `useState` and no local helpers at all.
It is 390 now, with 11. Two modules came out: `components/PodDrawerTabBody.tsx`
(211 lines, the `tab === …` chain and the CRD notices) and
`hooks/usePodDrawerLlm.ts` (39). Seven of the seventeen states were the LLM
tab's - loading, error, answer, model, elapsed time, context size, truncation -
along with their reset, which had been sitting inside the drawer's general
per-object reset effect. They are one hook now, and the reset lives where the
state does: an analysis belongs to the object it was run against, so moving to
another object clears it.

Lifting the tab chain out naively would have taken about fifty props, since it
reads nearly everything the drawer gets from its four hooks. Instead the
component takes those bundles whole - `lifecycle`, `logs`, `yamlActions`, `llm`
- typed as `ReturnType<typeof usePodDrawerX>`. The hooks already define
cohesive groups, so handing one over as a single value is more honest than
restating forty names: 25 props instead of ~50, and no new types. The drawer no
longer destructures `logs` at all, or half of `lifecycle`.

The tab body landed in the drawer's own chunk rather than the main bundle:
PodDrawer 88.21 → 89.27 kB, index unchanged at 335.33 kB.

The plan asked for 320 lines and this stops at 390. The remaining 70 are modal
state, the action handlers and the header with its six modals - the drawer
itself, not another chain to lift. Splitting further would mean a component per
modal.

Two more grep contracts needed repointing, bringing the running total to eight
source-text assertions edited purely because code moved - the cost 2.20.3 put a
number on.

Fifth of the sections in `docs/file-structure-refactor-plan.md`.

## 2.20.4 - Internal cleanup: App.tsx stops being the whole shell

No behaviour change. No route changes. Node-only ownership stays at Node 58 /
Python 0.

`App.tsx` was 1028 lines - about 525 of orchestration between hooks and one
JSX return of 416. It is 691 now, and its `return` reads as a list of what is
on screen: cluster rail, sidebar, topbar, tabs, section router, resource
workspace, terminal panel, three modals. Seven modules came out of it:
`components/AppSectionRouter.tsx` (221 lines, which surface a section shows),
`components/AppSidebar.tsx` (94, the resource tree with CRDs grouped by API
group), `components/AppResourceWorkspace.tsx` (87, the right column),
`components/AppTopbar.tsx` (73), `components/LazySurface.tsx` (22),
`hooks/useSectionNavigation.ts` (173) and `hooks/usePodUsageRefresh.ts` (65).

Two of the hooks were not in the plan. The sidebar and the router come to about
205 lines, not enough to get under 700, so three more seams had to be real
ones. `selectSection` alone was 68 lines: picking a section has never been
"show this section", it also decides which tab opens and in which namespace
scope, and the same `if (selectedNamespaces.includes("_cluster"))
restoreNamespacedSelection()` appeared seven times. `usePodUsageRefresh` is the
effect that keeps the pods table's usage column current from recorded samples.

Code splitting is intact: all eight lazy chunks are still separate and the same
size. The main bundle grew from 331.28 kB to 335.33 kB (gzip 101.91 → 102.90) -
not a chunk that moved, but the new modules themselves, module boundaries and
props where there used to be closures.

Six tests broke, which was the point. 2.20.3 measured that 50 of the 93
renderer tests assert on source text rather than behaviour; splitting a file
fifteen of them read proved what that costs. Not one assertion stopped being
true - they were looking in `App.tsx` and the subject had moved - and each was
repointed at the file it moved to. A behavioural test would have needed none of
those edits.

Fourth of the sections in `docs/file-structure-refactor-plan.md`.

## 2.20.3 - Internal cleanup: the renderer test junk drawer is sorted

No application code changed at all - `apps/desktop/src` is byte-identical to
2.20.2. No route changes. Node-only ownership stays at Node 58 / Python 0.

`tests/renderer-controllers.contract.test.cjs` was the largest file in the
repository: 2581 lines, 93 tests, 189 `readFileSync` calls, with themes,
namespace selection, manifest compare, SSH, the cluster rail, pagination, watch
coalescing, bulk actions, workspace tabs, drawer lifecycle and async action
feedback all sharing it. It is now twelve domain files - `theme`,
`namespace-selection`, `resource-table`, `workspace-tabs`, `bulk-actions`,
`drawer-lifecycle`, `yaml-editor`, `resource-usage`, `watch-and-loading`,
`resource-detail`, `release-surface` and the remainder under the original name
- over a shared `tests/helpers/renderer.cjs` holding `loadTypeScript`,
`resolveRendererModule` and the deterministic scheduler. Largest is 426 lines.
The same 93 tests pass, none rewritten, and `test:renderer` names all twelve
explicitly the way `test:gateway` already named its own.

The split doubled as an audit. Classifying all 93 by whether they execute
renderer code or only read a source file: 31 behavioural, 12 mixed, and 50 that
assert on source text alone. More than half the suite is a grep - a test that
breaks when a CSS class is renamed and passes straight through a real
regression. All 50 now carry `// grep contract: asserts on source text, not
behaviour.` in the code, and every file holding one explains what the marker
means. They were not rewritten here: this release is a move, and turning a grep
into a behavioural test changes what is being asserted.

Two gateway test files stay over 700 lines,
`resource-lists.contract.test.cjs` (798) and `llm.contract.test.cjs` (792).
They were never part of this section and are left alone.

Third of the sections in `docs/file-structure-refactor-plan.md`.

## 2.20.2 - Internal cleanup: the CSS hotfix layer stops being one

No user-visible change - not a colour, not a spacing, not a state. No route
changes. Node-only ownership stays at Node 58 / Python 0.

Three stylesheets still carried a header calling them a hotfix for 1.0.5 or
1.1.1: `drawer-controls-polish.css` (677 lines, 139 !important),
`related-panel-polish.css` (654 lines, 228 !important) and
`resource-summary-polish.css` (516 lines). Nine minor versions later, changing
anything about the drawer, the Related tab or a resource Summary still meant
guessing which of two files would win. They are now `drawer-controls.css`,
`related-panel.css` and `resource-summary.css`, the old 27-line
`related-panel.css` is merged into the first of those, and each begins with a
line about what it covers and why it loads where it loads. Seventeen
stylesheets instead of eighteen. 126 of the folder's 406 `!important`
declarations are gone.

Reading all eighteen with a parser, in the import order the renderer actually
uses, contradicted the assumption this patch started from.
`resource-summary-polish.css` was never an override layer: not one of its 75
selectors appears anywhere else, so there was nothing to fold it into.
`drawer-controls-polish.css` is barely one either - 213 selectors, 8 of them
shared - and folding it into `drawer.css` would have been a bug, because it
loads after `terminal.css` on purpose, to settle primary-button colours that
`terminal.css` also sets with `!important`. Only `related-panel-polish.css` was
a real layer, and that is the one that got merged.

280 of the 406 `!important` had to stay. `layout.css` declares `.primary {
background: ... !important }` at specificity 100, which forces every rule
wanting a different primary-button colour to use `!important` as well and then
settle it by specificity - the origin of selectors like `.pod-drawer
.drawer-content button.primary:not(.danger):not(.danger-button):hover`. Inside
the polish files, `!important` also holds their own ordering together, since
they were written `!important`-first. Removing everything not contested by
another file flipped 1044 cascade outcomes on the first attempt; untangling it
properly means reworking the button cascade application-wide, and is now
section H of the plan with its own release.

That nothing changed was established by comparing, for every pair of
declarations that set the same property and share a class in their selectors,
which one wins - 18211 pairs, zero flipped, zero gone, zero new. That reasons
about selectors rather than the DOM, which is why the regression checklist
walks the drawer, the Related tab and Resource Summary on all eight themes.

Second of the sections in `docs/file-structure-refactor-plan.md`.

## 2.20.1 - Internal cleanup: the resource normalizers become a directory

No user-visible change. No route changes. Node-only ownership stays at Node 58
/ Python 0.

`main/backend/resources/normalizers.ts` had grown to 926 lines around 25
exports - about twenty independent `xxxSummary(item)` functions, one per family
of Kubernetes resource, sharing a file only because that is where they were
first written. Two of those names were ever used from outside the file:
`normalizeResourceItems` and the `ResourceRow` type.

It is a directory now, one file per family - `pod`, `node`, `workload`,
`network`, `rbac`, `misc` - over a shared `primitives.ts` for reading a
manifest safely, with `index.ts` holding the resource-to-normalizer table. The
largest file is 216 lines instead of 926. The barrel re-exports exactly what
the single file exported, so not one import in `src/` changed.

Function bodies were copied, not edited: a normalizer that rounded a value one
way before rounds it the same way now. Two helpers moved next to their only
caller rather than into the shared primitives - `effectivePodResource` into
`pod.ts` and `formatBytesQuantity` into `node.ts`.

`tests/resource-lists.contract.test.cjs` required the compiled
`normalizers.js` directly and now points at `normalizers/index.js`, with the
same set of imported names. Note that `tsc` does not clean `dist/`, so a tree
built before this release keeps a stale `normalizers.js` beside the new
directory and CJS resolution prefers the file; delete it or build clean.

First of seven sections in `docs/file-structure-refactor-plan.md`.

## 2.20.0 - a Service says how to reach it

Working that out used to mean reading the type, the ClusterIP and the port list
and assembling the address in your head. A Service's Summary now carries a How
to reach it section: the cluster DNS name per port, the ClusterIP, the node
ports, every load balancer address and external IP, the name an ExternalName
answers with, and the kubectl port-forward line that reaches the Service from
the machine KubeDeck runs on. Every line is a button that copies it.

A scheme is written only where the port says what it speaks - by its name, by
appProtocol, or by being one of the numbers everybody uses for HTTP. A port
named http becomes http://web.shop.svc.cluster.local:80; a port named pg stays
postgres.data.svc.cluster.local:5432, because http:// in front of a database
port is an address that cannot work.

Nothing in the section is a link. A ClusterIP is not routable from your machine
and svc.cluster.local does not resolve on it, so a clickable link would be a
promise the application cannot keep - and KubeDeck only opens localhost URLs
anyway. The one genuinely openable address, a running port-forward's
http://127.0.0.1:..., is a link where it already was, in the Port forwards
panel.

An address two ports share - 53/UDP and 53/TCP are the usual pair - is printed
once, with both ports named beside it. A headless Service says its name
resolves to the pod addresses rather than to one address, and an ExternalName
shows the name and nothing else, since nothing else applies.

The gateway sent a Service's ports only as the string a table cell prints,
`http · 80 → 8080/TCP`, which no address can be built from; the pieces travel
now too.

No route changes. Node-only ownership stays at Node 58 / Python 0.
## 2.19.0 - nodes sort by one chosen annotation

Sorting a table by "annotations" would compare every annotation joined into
one string, alphabetically by key, and on nodes the first key is the same on
every row - the order would not change. The Labels column already demonstrates
this: it sorts on a string that starts with beta.kubernetes.io/arch=amd64
everywhere. What sorts is one chosen annotation.

The Annotations column's header opens the menu the Usage column has had for
years, a list of what to sort by. A usage column's metrics are three known
numbers; annotation keys belong to the cluster, so the list is built from the
keys the loaded nodes carry, the ones on the most nodes first. Values compare
the way the rest of the table compares text, counting rather than spelling, so
a ttl of 5 sorts before 30, and a node without the annotation sits at the low
end - where a node without a usage reading already sits - so descending puts
those last.

The cell reads `8 annotations` and opens the popover the labels +N opens: every
key with its value beneath it, monospace, scrollable, in the page body so
nothing clips it. No chips - an annotation's value is a JSON document or a
command line and none of that reads at the width of a column. Clicking an entry
filters the list by key=value, and the table's filter box searches annotations
now; it could not before, because the filter only ever searched the columns on
screen and annotations had no column.

The column starts hidden, the first in KubeDeck to do so: most annotations are
written by the CNI and the cloud controller for themselves, and the column is
for the clusters where somebody put something in them worth sorting by. Reset
columns restores that default rather than showing everything.

The three popovers - the columns menu, the labels +N and this one - share one
hook that places them, dismisses them and keeps them attached to their button;
each carried its own copy of that effect before. The renderer's contract tests
also load relative imports for real now: a module that imported another
renderer module used to be handed an empty object for it, so anything it called
there was undefined at run time.

No route changes. Node-only ownership stays at Node 58 / Python 0.
## 2.18.0 - node labels tell nodes apart, and annotations arrive

The Labels cell read `Role: true · Type: k3s · OS: lin… +1`, with everything it
hid stuffed into a native tooltip, and annotations reached the interface only
as raw YAML.

Roles are not labels. `node-role.kubernetes.io/control-plane` carries no value
or the value `true`, and the meaning is in the suffix of the key, so a chip
reading `Role: true` said nothing. Roles now have a column of their own, where
kubectl puts them, listing control-plane, worker and etcd as words; the
pre-1.16 `kubernetes.io/role` spelling is read too.

The labels that are shown are the ones that tell nodes apart. A label nobody
aliased is one somebody in this cluster chose, and it distinguishes a node in a
way `OS: linux` on every row never will, so those come first, then topology,
then the generic ones. Two chips instead of three: two read in full beat three
cut in half at the width of the column.

`+N` opens a popover rather than filling a tooltip - every label as key=value,
monospace, scrollable, rendered into the body so nothing clips it. Clicking a
label, in the cell or in the popover, filters the list by it, which turns
labels into a way to slice a node list; the row still opens from anywhere else
in it.

A node's Summary gained a Labels and annotations section that shows both in
full: complete keys, monospace values, nothing truncated, a long key wrapping
rather than ending in an ellipsis. Entries are grouped by the domain in front
of the slash - the one split that needs no curated list of interesting keys,
because it says who wrote the entry - with what somebody here set open and the
dozens Kubernetes and the CNI write for themselves collapsed. There is a filter
over both, copy per group, More for an annotation holding a whole JSON
document, and no last-applied-configuration, which is the object again and
already in the YAML tab.

Both popovers, this one and the columns menu, now place themselves through one
shared helper instead of two copies of the same arithmetic.

No route changes. Node-only ownership stays at Node 58 / Python 0.
## 2.17.0 - a CronJob can be run by hand

Run now sits beside Delete in the CronJob drawer and starts one run
immediately. It does what kubectl create job --from=cronjob/<name> does: the
job template is copied out of the CronJob and one Job is created from it. The
schedule is not modified, the CronJob is not suspended, and the next scheduled
run happens as it would have anyway.

A Job needs a name of its own. The controller names its scheduled runs
<cronjob>-<unix-minute>; a manual run says so, and carries the second rather
than the minute, so two runs a few seconds apart cannot collide. A long
CronJob name is truncated to leave room for the suffix, because Kubernetes
takes a DNS-1123 label of at most 63 characters.

The name is fixed the moment the button is pressed rather than while the
confirmation is open, so the command in the preview is the command that runs -
the confirmation would not be worth reading otherwise. Running a CronJob is
treated as a mutating action and carries a typed confirmation, the way Restart,
Redeploy and Scale do.

Authorization is checked first with kubectl auth can-i create jobs in the
CronJob's namespace, so a missing permission is reported as a permission
problem rather than a raw kubectl failure, and the run is recorded in the audit
trail as resource.trigger carrying the name of the Job it created.

No route changes. Node-only ownership stays at Node 58 / Python 0.
## 2.16.1 - the pagination bar sits at the bottom of the window

A resource table is a column: the header and the toolbar keep their height,
the rows take what is left and scroll, and the pagination bar keeps its height
at the bottom. That only works if the panel holding them fills the window, and
it did not - the rules meant to stretch it named .table-surface, an element an
earlier layout left behind and no component renders any more, so they matched
nothing.

With a namespace full of pods this was invisible, because the contents already
filled the window. On three CronJobs or five nodes the pagination bar ended up
a couple of centimetres below the title with the rest of the window empty
under it.

The rules now name the panel the layout actually has. The empty state moved
with it: there is nothing to scroll without rows, and a lone header row
holding the free space would have pushed "Nothing here yet" down beside the
pagination bar, so the message takes that space and sits centred in it.

This was also why the columns popover was cut off before 2.15.2 - the panel it
opened from ended just below the toolbar. That was fixed from the other side
by moving the popover out of the panel, and both fixes stand.

No route changes. Node-only ownership stays at Node 58 / Python 0.
## 2.16.0 - a found match is highlighted, not selected

Typing a query in Find in YAML and pressing Enter jumped to the first match -
and moved the focus into the editor with that match selected. The second
Enter, the one meant to step to the next match, went to the editor rather than
the search box, and since 2.15.0 Enter in the editor inserts a newline. A
newline over a selection replaces it: the text just found was deleted and the
manifest was left dirty.

The match is no longer selected. The editor paints it as a decoration - visual
only, nothing a keystroke can replace. The caret does not move and the focus
stays in the search box, so Enter and Shift+Enter keep stepping through the
matches.

Every occurrence is tinted now, with the one being stepped to picked out by a
stronger fill and an outline. The highlight is recomputed from the draft on
every change, so it can never sit on text that has moved, and repainting never
scrolls - only an explicit jump does, and a jump still opens the fold hiding
its match. Stepping backwards from a fresh query lands on the last match
instead of skipping it.

The log viewer searches the same way. Its query still filters the lines and
Current view still downloads what the filter left, but the search gains the
counter, the arrows, Enter and Shift+Enter, and scrolls the current occurrence
into the middle of the pane. Every occurrence in a line is marked rather than
only the first. Both searches are one piece of code underneath, so the
counters count the same things in both tabs.

No route changes. Node-only ownership stays at Node 58 / Python 0.
## 2.15.2 - the columns popover is no longer cut off

On Nodes it was cut off almost every time, because the list of columns is
longer than the list of nodes. The popover was positioned inside the resource
table panel, and that panel is only as tall as its own content: a namespace
full of pods fills the window and left room for the popover, three nodes did
not, and the panel clips what overflows it. Which columns were reachable
depended on how many rows the table happened to have.

position: fixed would not have escaped the clip either - the panel declares
container-type for its container queries, which makes it the containing block
for fixed children too - so the popover now renders into the document body and
is positioned from the rectangle of the button that opens it.

Outside the panel, the window bounds it instead: it opens upwards when there
is more room above, its height is capped to the space actually available with
the list scrolling inside it, it stays inside the window horizontally, and it
follows the button when the window is resized or the content behind it
scrolls. Escape closes it now, which it did not before.

The columns themselves are unchanged: same list, same order, reordering and
resizing in the header as before, the last visible column still cannot be
unchecked, and Reset columns still restores the default set.

No route changes. Node-only ownership stays at Node 58 / Python 0.
## 2.15.1 - collapsing groups in the manifest diff expands again

Compare manifests computed its fold regions twice, once from each side, and
each copy carried its own key built from that side's line numbers. A block
present in both manifests therefore had two keys for one visible fold.

Collapse top-level groups added both. A chevron toggled one of them, the other
kept the rows hidden, and the chevron - reading only the key it toggled - had
already redrawn itself as open. The group looked expanded and stayed folded,
and only Expand all could recover it.

A fold is now the span of diff rows it covers rather than a side and a line
number, and the left and the right region of the same block merge into one
fold, the wider of the two. One key, one collapsed state, both panes reading
it.

Two smaller things fell out of the same rewrite. A fold no longer swallows the
rows after it: rows the other side added carry no line number here, and the
region scan kept absorbing them past the end of the block, so collapsing
metadata could hide an added line belonging to spec. And the chevron is drawn
only on the pane that has a line on that row, not beside a blank one.

Collapsed groups are forgotten when the compared resource changes, and a key
that no longer names a fold is dropped - Expand all used to stay enabled with
nothing left to expand.

No route changes. Node-only ownership stays at Node 58 / Python 0.
## 2.15.0 - the YAML editor is CodeMirror now

Alt+drag selects a rectangle across lines, typing reaches every caret in it at
once, and undo takes the whole multi-caret edit back as one step. The old editor
was a textarea with a highlight layer behind it, and a textarea has exactly one
caret, so this needed the editor replaced rather than extended.

Tab had no handler at all before: pressing it in the YAML editor moved focus out
of the editor. It now shifts the indent of the selected lines, and Shift+Tab
shifts it back. Alt+Shift+arrows move lines, Ctrl+D duplicates, Ctrl+/ comments,
F3 and Shift+F3 step the toolbar's search from inside the text.

Folding moved into the editor, so the manifest is one document again instead of
several textareas split around each collapsed region with the chevrons
positioned by hand. Which groups are foldable is still decided by KubeDeck's own
YAML analysis, so Collapse top-level groups collapses exactly what it did
before. Highlighting comes from the Lezer YAML grammar rather than a
line-by-line regular expression, and still reads every colour from the
application's CSS variables, so a theme change repaints it.

The editor is a lazily-loaded chunk, fetched when a drawer or the kubeconfig
editor opens: it grows from about 2 KB to about 334 KB (109 KB gzipped).
CodeMirror, Lezer and their bundled transitive packages are MIT and are listed
in the third-party notices.

One behaviour is deliberately gone: with text in the Find in YAML box, Enter
inside the editor used to jump to the next match instead of inserting a newline,
so a query left in the box quietly blocked typing new lines. Enter in the editor
is a newline again.

No route changes. Node-only ownership stays at Node 58 / Python 0.
## 2.14.0 - performance pass

A release about what KubeDeck stopped doing. The resource table repainted every
row of every column once a second, because the age column's clock was read at
the table level; the clock now lives in the age cell, is shared by every reader,
and compares the rendered text rather than the time, so a pod up for twelve days
is skipped entirely. The pod drawer ticked on every tab though only Summary
shows an age, re-rendering the terminal and the YAML editor for nothing.

Rows were sorted with `localeCompare` and an options object, which rebuilds the
collator behind every comparison: 217ms per sort of five thousand rows became
11ms with a cached `Intl.Collator`, in the identical order. Two values handed
to the table were rebuilt on every shell render and defeated its filter and sort
memoisation. The main process kept expired resource snapshots for the whole
session, because only a read swept them and the tables deliberately read live.

The one behavioural change: watch events are coalesced with a floor and a
ceiling, not only a settle time. Resetting a 350ms timer on every event meant a
cluster emitting them faster than that never reloaded at all - and the polling
fallback stays off while the socket is healthy - while a cluster just below that
rate got a full `kubectl get -A -o json` per event. Reloads are now at least one
second and at most three seconds apart under a stream of events, and unchanged
on a quiet cluster.

No route changes. Node-only ownership stays at Node 58 / Python 0.
## 2.13.4 - Help and About describe the application again

The quick start still told people to pick a cluster in the top bar, which the
left rail replaced several releases ago. Help now also covers cluster
connection and what the rail badges mean, the LLM and Secret drawer tabs, the
usage history on a pod's Summary, the Overview, Port-forwards and Audit
sections, and Ctrl+K.

About had no licence in it. KubeDeck is Apache-2.0 and redistributes
third-party components, but both facts lived only in repository files that
someone running the portable exe does not have. A licensing card now carries
the licence, the copyright line quoted verbatim from NOTICE, and a pointer to
the third-party notices.

Copy diagnostics now reports whether each cluster is connected and the public
LLM status, which are the two things people were asked for and could not find.
The status shape carries no API key.

No route changes. Node-only ownership stays at Node 58 / Python 0.
## 2.13.3 - Hide prompt no longer waits for the model

Opening the LLM prompt preview and then starting an analysis left the prompt
filling the tab with its own button greyed out until the answer arrived. The
button was tied to a flag shared with the analysis, but closing the preview
sets a boolean and returns without touching the network - only opening it has
anything to wait for. The button now waits on its own work alone, so closing is
always available and opening during a run is allowed.

No route changes. Node-only ownership stays at Node 58 / Python 0.
## 2.13.2 - Things that were visible but not reachable

Terminal numbers were invisible on the light theme: only eight of the sixteen
ANSI colours were given to xterm, so the bright half stayed at xterm's own
dark-background defaults. `top` prints its summary values in bold white, xterm
renders bold in the bright colour, and that landed at 1.08:1 against the light
background. All sixteen slots are defined per theme now, and a test measures
the contrast rather than trusting the eye.

A resource path in the Problems panel broke one character per line. The panel
is sized by the drawer beside it, not by the window, and its responsive rules
were viewport media queries. It uses container queries now.

Find in YAML counted matches without going to them: the textarea stopped being
the scroll container when the folding editor arrived, so writing scrollTop on
it did nothing. The container is scrolled now, positioned by measuring the
line's own row.

`scripts/set-version.ps1` also left the pinned workspace dependency behind,
which failed the lock refresh with a 404.

No route changes. Node-only ownership stays at Node 58 / Python 0.
## 2.13.1 - Saving settings no longer greys out the cluster rail

Pressing Save in Settings made every cluster badge go to the disconnected
colour while nothing was actually disconnected. `GET /config` and
`PUT /settings` both return a whole AppConfig, and only the first carried the
connection state - so saving settings replaced the interface's config with one
that had none. Both now go through a single builder, and an absent connection
list is treated as "not reported" rather than "nothing connected".

No route changes. Node-only ownership stays at Node 58 / Python 0.
## 2.13.0 - Clusters connect on request, and usage is read at source

Clusters no longer stay connected forever. Every cluster that had been opened
left a usage sampler and one `kubectl get --watch` process per viewed resource
kind running against it, and none of it stopped when the user moved on. The
rail now carries the switch: left click connects and opens, right click offers
Connect and Disconnect, and a ring says which state the cluster is in - green
connected, dim grey not connected, red for a failed connection. Disconnecting
releases watches, the sampler, port forwards, pod terminals, node SSH and the
cached snapshots, and keeps them released. Sessions someone may be using are
named and counted before they are closed.

Usage sampling now reads `/apis/metrics.k8s.io/v1beta1/pods` instead of the
table `kubectl top` prints, keeping nanocore precision and the scrape
timestamp. Sampling moves to 15 seconds to match `--metric-resolution`, and a
scrape already recorded is discarded so polling at that rate cannot count one
measurement twice. The chart gained a 15-second view of the last hour; every
percentile still comes from the five-minute grid covering 24 hours.

Adds `POST /clusters/{cluster_id}/disconnect`. Node-only ownership moves to
Node 58 / Python 0.
## 2.12.1 - The pod Usage column shows usage again

- Fixed the Usage column showing `N/A` for a pod that had usage, and keeping it. Three causes. A reading of zero was discarded: the store decided whether a metric was present by testing its sum against zero, so an idle pod reporting `0m` CPU had no CPU history at all. CPU and memory now carry their own sample counts, which also corrects their averages - metrics-server reports memory from its first scrape but needs two before it can derive a CPU rate, so a bucket can hold more memory readings than CPU ones, and dividing both by the shared count deflated whichever arrived late. Files written by 2.12.0 are migrated on load.
- The reported window came from bucket starts, which round down to five minutes, so a pod observed for 90 seconds was described as "5 min recorded". It now comes from real sample timestamps.
- The column never refreshed. The table is driven by watch events and a settled pod produces none, so the list was not reloaded and the column kept the values from the load that first showed the pod - for a pod created seconds earlier, none at all, while the age column ticked live and made the row look fresh. Adds `GET /clusters/{cluster_id}/pod-usage`, which returns current usage for the pods in scope entirely from samples already recorded and runs no kubectl command, so the table refreshes its numbers every 30 seconds without paying for the `kubectl get pods` half of a list reload. A row whose usage is unchanged keeps its identity, so a refresh that changes nothing does not re-render the table. Node-only ownership moves to Node 57 / Python 0.
- A row the list call returned no metric for is now filled from the most recent recorded sample, and only if it is under two minutes old, so a pod that stopped reporting goes back to blank instead of keeping its last reading.
- Recorded usage is written to disk before the awaited SSH, terminal, port-forward and watch teardown rather than after it: any of those rejecting used to skip the write and cost every sample since the last periodic flush.
- The usage history panel in the drawer re-reads every 30 seconds instead of fetching once when the tab opens, so a pod whose first samples arrive later stops showing "no samples recorded yet". Sampling moves from 60 to 30 seconds, matching the panel; metrics-server scrapes kubelets every 15 seconds by default, so sampling faster would only record the same scrape twice.

## 2.12.0 - Usage history for pods, and Russian LLM answers

- KubeDeck now records what pods actually consume and shows it in the pod summary. Until now the only figure available was the current one, which cannot answer whether a request or a limit is set sensibly. There is no Prometheus behind this: samples are taken by KubeDeck itself, so the history covers the time the application was running, and every figure is shown together with how much of the 24-hour window it rests on. Collection has no per-view cost - the `kubectl top pods` call the pod table already makes is recorded as it passes, and a background `kubectl top pods -A` runs once a minute for clusters that have been opened, so history keeps accumulating while you work elsewhere. Samples are folded into five-minute buckets (average, peak, sample count), kept for 24 hours, and persisted under `%APPDATA%/KubeDeck/metrics` so a restart does not start from an empty window; the store is bounded at 2000 series per cluster and a removed cluster takes its history with it.
- Sustained load and peaks are kept apart, which is the whole point: p50/p95 are percentiles over five-minute averages - what a request has to cover - while max is the highest five-minute peak, what a limit has to survive. A pod idling at 120m that spikes to 900m reports `p50 120m, p95 588m, max 900m` instead of one instantaneous number.
- History survives a redeploy. A Deployment's pods are owned by a ReplicaSet whose name carries the pod-template-hash, so keying on the pod or the ReplicaSet would reset the history at every rollout - exactly when before/after comparison matters. The hash is removed using the pod's own `pod-template-hash` label to recover the Deployment underneath; StatefulSets and DaemonSets own their pods directly, and a CronJob's Jobs are unwrapped the same way. Replica values are pooled rather than summed, because a request is sized per pod, and window coverage counts distinct wall-clock slots so replicas do not inflate it.
- The pod Summary tab gains a Usage history section: a bar per five-minute bucket for CPU and memory (solid = average, lighter cap = peak) with dashed request and limit markers, p50/p95/max above them, and the covered share of the window. The scale includes the request and limit so a pod far below its request does not draw a full bar. A pod with several replicas also gets the same figures across the whole workload. Adds the `usage-history` operation to the resource details route (Node 56 / Python 0 unchanged).
- The LLM analysis receives the same numbers as a `USAGE HISTORY` context section - percentiles, peak, configured request and limit, workload rollup - with coverage stated first so a conclusion drawn from twenty minutes is not presented as if it covered a day, and an explicit note on how to read the percentiles. With nothing recorded the section says so and instructs the model not to infer request sizing from absent history, so missing data is not read as low usage.
- Fixed the LLM analysis answering in English. The renderer sent the stored UI language preference, which is `system` by default, and the prompt defined only `ru` and `en` - so `system` matched neither branch and the model fell back to English. The answer language is no longer a request field at all: the analysis is always written in Russian regardless of the interface language. Kubernetes terminology is now explicitly kept in its original form - resource kinds, phases, statuses and reasons, manifest fields, image and namespace names, CLI flags are not translated or transliterated. This also fixes the English direction, which was broken symmetrically: the rendered section titles, the healthy-pod wording and the default request were hardcoded Russian.

## 2.11.2 - Traefik and Gateway API in Related, Service endpoints, and an always-editable YAML tab

- The Related tab now understands Traefik and Gateway API routing, which it previously ignored entirely: it only knew the built-in `Ingress`, and only looked for it from a Service. `IngressRoute`, `IngressRouteTCP`, `IngressRouteUDP`, `Middleware`, `HTTPRoute`, `Gateway` and `GatewayClass` are now linked in both directions, including a route's Services (with the port), its middleware chain, its TLS Secret, a Gateway's class, listener certificates and attached routes. A Pod reaches all of it transitively through the Services that select it, shown as `routes to pod` with the Service it goes through. Both the `traefik.io` and the older `traefik.containo.us` API groups are recognised, a `kind: TraefikService` reference is linked as such, and an `Ingress` now also links the Secrets from its `spec.tls`. Because Traefik and Gateway API both allow a route to name a Service in another namespace, those routes are searched cluster-wide while a built-in `Ingress`, which cannot cross namespaces, is not.
- Route CRDs are only queried when the cluster actually serves them. The Related route reads the cached `kubectl api-resources` discovery that Global Search already uses, so a cluster without Traefik or Gateway API issues no extra kubectl call and shows no failed source in the diagnostics strip. Discovery also supplies the namespaced flag, so a cluster-scoped custom resource is no longer queried with a namespace, and it is fetched concurrently with the target object rather than ahead of it.
- A Service's Summary tab now shows its endpoints: ready out of total, the not-ready count, and the list itself with address, ports, backing Pod and ready state, with node and zone in the tooltip. A Service that nothing backs says so. The `Ready endpoints` tile that existed before never rendered, because it read a field the backend has never produced. Endpoints are read from `EndpointSlice` with a label selector so the API server returns only that Service's slices; counts are exact and the list is capped at 100 entries. Adds the `endpoints` operation to the resource details route (Node 56 / Python 0 unchanged). A Pod's summary also gained the node IP next to the node name.
- The resource drawer remembers the last tab per resource kind. Walking from pod to pod with YAML open no longer reopens Summary every time, while switching to another kind still starts on Summary. A remembered tab the next resource does not offer falls back to Summary.
- The YAML tab is editable immediately, with no Edit button to press first, and sections stay collapsible while editing instead of the two being separate modes. Collapsing a section replaces it with a summary row and splits the rest into editable blocks around it, so typing in one part never disturbs a fold elsewhere; searching forces the folds open so a match inside a collapsed section is still reachable. The collapse button now greys out once everything it would collapse already is, matching the expand button.
- Fixed a second scrollbar inside every section of the grouped YAML editor, caused by sizing a section from a line count times a line height: a fractional line box rounds up per line and the accumulated overflow re-armed the inner scroll container. Fixed the YAML caret sitting right of the character it edits, caused by the invisible input layer carrying both `inset: 0` and a content-box `width: 100%`. Fixed the gap in line spacing at a fold boundary, and CRD group headers in Related now read `IngressRoutes` and `HTTPRoutes` rather than the flattened `Ingressroutes`.

## 2.11.1 - Faster node usage charts, namespace selection and CPU usage without limits

- Fixed node usage charts taking a long time to appear. The resource list route awaited `kubectl get` before starting `kubectl top`, so Nodes, Pods and Namespaces paid for two kubectl round trips in sequence; the metrics command and the resource quota lookup now run alongside the list, in the cluster overview as well. Per-node disk usage costs one `kubectl get --raw .../stats/summary` process per node against the slow kubelet summary endpoint: the fan-out went from two to twelve concurrent requests, serving the nodes list now starts those fetches in the background instead of waiting for the table to ask, overlapping lookups of the same node share one in-flight request, the cache window moved from 30 seconds to 5 minutes on both sides, and row updates are coalesced into one table update.
- Fixed the namespace selector losing the selected namespace while clicking through resources. The periodic namespace refresh rewrote the remembered per-cluster selection unconditionally, including while a cluster-scoped resource was open and for clusters the user had already left; restoring a selection fell back to All namespaces whenever none was stored, discarding the scope on screen; and opening a resource from Global Search, Events or Related always narrowed the selector to that object's namespace and remembered it, collapsing an All namespaces or multi-namespace selection for good.
- Unchecking a namespace in the selector no longer drops it back into the alphabetical list under the cursor. Every namespace touched while the menu is open stays in a block at the top, checked or not, separated from the rest. That block also survives closing the menu: up to five namespaces stay in it for 15 minutes after they were last selected, most recently used first, then age out and return to alphabetical order; the current selection is always held there too and does not count against the five. The order is recomputed only when the menu opens, so nothing moves while it is on screen. Recency is per cluster and is not persisted across restarts.
- Fixed sorting by the Usage column, which did nothing. The cell holds several bars, so there was no single value to sort by: the header sorted pods on a field that does not exist and nodes on a formatted multi-line string. Clicking it now asks which value to sort by — CPU %, RAM % or Disk % for nodes, CPU or RAM for pods, CPU, RAM or Storage for namespaces — and picking the value that is already active flips the direction. Sort direction is now an arrow on the header instead of an ASC/DESC badge, with the direction carried on the header cell for screen readers. Rows with no reading sort to the low end instead of scattering through the order.
- Pods without a CPU limit now show their CPU usage. The usage bars were computed only against a limit, and CPU limits are omitted far more often than memory limits, so most pods showed `No limit` with the reading hidden in the tooltip. The Usage column now falls back from limit to request to the raw reading; a ratio against a request is shown unclamped and marked as a softer baseline, because a request is a scheduling floor rather than a ceiling.

## 2.11.0 - Namespace scope fix, cluster rail and Windows icon

- Fixed the resource table keeping the rows of the previously selected namespace after switching to All namespaces. Rows now belong to the scope (cluster, resource, namespace selection) they were loaded for and are cleared before the request is awaited when that scope changes, and silent watch-driven refreshes coalesce into one trailing refresh instead of aborting a running load of the same scope.
- Fixed the running Windows application showing the default Electron icon in the window, taskbar and Alt+Tab while the artifact itself carried the KubeDeck icon: the window now loads the bundled icon, the icons ship with the payload, rcedit stays enabled for the packaged executable, and Windows gets the dev.kubedeck.app AppUserModelID.
- Added cluster kubeconfig editing in Settings: the file opens in a YAML editor, is validated before it is written, keeps a .bak copy of the previous version and requires typing the cluster name to save. Saving closes the cluster's watch, port-forward, terminal and SSH sessions and clears its caches, because the API server or context may have changed. The content never reaches logs, the audit trail, persisted UI state or the LLM. Adds GET and PUT /clusters/{cluster_id}/kubeconfig (Node 56 / Python 0).
- Clusters are now switched from a vertical icon rail left of the resource navigation instead of the topbar dropdown; the rail shows active, opening and unavailable clusters, supports arrow-key navigation and carries the kubeconfig import button.

## 2.10.3 - Performance and memory-leak fixes

- Fixed a memory leak: `WatchManager` never removed stopped or crashed resource-watch sessions from its internal session map, so `this.sessions` grew without bound over a long-running session as users switched between resource tabs, namespaces and clusters (each switch starts a new kubectl watch without the renderer ever calling `stop()` on the old one). Explicitly stopped sessions are now removed immediately; sessions that end because the underlying process exited on its own are kept visible in `GET /watches/status` for 5 minutes (so a crash reason can still be inspected) and then swept.
- Fixed an O(n²) allocation pattern in the resource table's row-selection bookkeeping that ran on every data refresh and, separately, every second while a row-age column was visible; the UI stays responsive with a large selection active on a busy, auto-refreshing table.
- Several other performance and stability fixes across resource caching, node metrics polling and search: see the implementation plan (`docs/perf-audit-2.10.3-plan.md`) for details on each.

## 2.10.2 - Internal cleanup: shared HTTP error handling and terminal helpers

- Fixed a rounding/unit-support mismatch between two independent CPU/memory quantity parsers: pod resource requests/limits (`resources/normalizers.ts`) now support `Pi`/`Ei` suffixes and truncate the same way node/pod metrics already did, so the same value no longer rounds differently depending on which code path produced it.
- No other user-visible change. Consolidated 14 duplicate `decodePathPart` helpers, 12 duplicate HTTP error dispatchers, and 4 duplicate error classes across backend routes and WebSocket modules into shared `validation.ts`/`routes/routeErrors.ts` code.
- Extracted `PodDrawer.tsx`'s logs and YAML-action state/handlers into `hooks/usePodDrawerLogs.ts` and `hooks/usePodDrawerYamlActions.ts`, and the duplicated xterm session helpers from `NodeSshTab.tsx`/`TerminalTab.tsx` into `utils/xtermSession.ts`.
- Removed the unused `EventsTab.tsx` component (superseded by `ResourceSummary`'s events view).

## 2.10.1 - Encrypted LLM API key storage

- Stopped storing the LLM API key as plaintext in `config.json`: it is now encrypted at rest via Electron `safeStorage` in `secrets/llm-api-key.bin` (`0700`/`0600` permissions) and decrypted only in-process for the duration of an outbound LLM request.
- `config.json`, `GET /config` and `PUT /settings` now carry `llm.apiKeyConfigured: boolean` instead of the key value; the raw key is never echoed back to the renderer.
- Added a one-shot migration that moves any existing plaintext key (including `config.backup.json`/`config.broken.json` copies) into encrypted storage on first launch after upgrade, tightening file permissions even when encrypted storage isn't available.
- `PUT /settings` and `POST /llm/test` accept a dedicated `apiKeyUpdate` (`keep`/`replace`/`clear`), preserving the "test an unsaved key" flow without ever persisting it unless explicitly saved.
- Exposed `secretStorageAvailable` via `GET /llm/status` so Settings can warn when encrypted storage isn't available on the host (relevant for headless Linux without a keyring).
- Hardened `config.json`/`config.backup.json` to `0600` permissions on save (POSIX).

## 2.10.0 - Apache-2.0 license, SSH host key verification and Linux builds

- Published KubeDeck under the Apache License 2.0 with a NOTICE that reserves the KubeDeck name and icons, and added a third-party notices document covering every redistributed component.
- Verified SSH host keys for Node SSH: an unknown host now shows its algorithm and SHA256 fingerprint and requires explicit confirmation before any password, passphrase or agent signature is offered to the server.
- Refused connections to a host whose remembered key changed, without offering to trust the new one; the remembered key can only be removed explicitly in Settings.
- Verified the jump host independently of the target host, so trusting one grants nothing to the other.
- Added a Settings section listing remembered SSH host keys with their algorithm, fingerprint and confirmation date, plus per-entry removal.
- Stored confirmed fingerprints in `hostkeys.json` inside the application data directory, written atomically with `0600` permissions.
- Added Linux x64 AppImage packaging with `npm run package:linux`, a Linux release payload gate and Linux application data paths.
- Restricted the packaging `afterPack` hook to macOS so Windows and Linux builds no longer run a macOS-only path repair.
- Added Gateway routes `GET` and `DELETE /ssh/known-hosts`; Node route ownership moved from 52 to 54.

## 2.9.3 - Steel Graphite and packaged UI fixes

- Added the Steel Graphite theme with neutral charcoal surfaces, cool blue interaction states, accessible status colors and a matching terminal ANSI palette.
- Repaired the Capacity group selector and responsive cards so labels and CPU, memory and storage values remain readable.
- Restricted packaged renderer navigation to its HTML entrypoint so lazy JavaScript chunks cannot replace the application window.
- Added a committed multi-size Windows icon so portable packaging no longer converts the large source PNG through the failing WebAssembly icon tool.
- Kept Pod Terminal and Node SSH theme updates inside the shared persistent Terminal Workspace without changing Gateway protocols.
- Synchronized English, Russian, release metadata and cross-platform artifact names for 2.9.3; the planned 2.9.2 fixes are included in this release.

## 2.9.1 - Unified Terminal Workspace

- Moved Node SSH from the resource drawer into the same persistent bottom workspace as Pod Terminal.
- Kept up to five Pod or SSH sessions mounted across resource navigation and tab switching.
- Added pointer and keyboard vertical resizing with a safe viewport clamp and locally persisted panel height.
- Made the Pod xterm viewport consume the resized workspace height instead of leaving an empty grid row.
- Kept SSH passwords and passphrases in live renderer state only and preserved the existing authenticated Gateway protocols.
- Made Help read the packaged application version dynamically and synchronized English, Russian, architecture, security, and release documentation.

## 2.6.0 - Pinned Pod Terminal

- Moved the active Pod Terminal outside resource drawer identity so navigation no longer closes its WebSocket session.
- Added a persistent terminal panel with cluster, namespace, pod and container identity plus collapse, expand and close controls.
- Added a visible panel resize handle with locally persisted width and height.
- Kept one terminal session at a time and require confirmation before replacing it with a different target.
- Preserved the existing xterm, kubectl exec, PTY and paste paths without new dependencies or backend routes.

## 2.5.2 - Large resource pages and namespace search

- Added a 2,000-row page size while retaining the 200-row default and all existing choices.
- Kept selected namespaces visible while searching so the active selection can be replaced without clearing the query.
- Preserved backend loading, watch behavior, multi-select and per-cluster namespace state.

## 2.5.1 - Pod watch load and sticky table headers

- Disabled interval polling while the live resource watch is healthy and retained the configured polling fallback after watch failure.
- Started kubectl watches with `--watch-only=true` to avoid replaying existing resources as an initial event burst.
- Kept resource table column names visible during vertical scrolling with the existing table and scroll container.
- Added focused renderer and Gateway contracts without new dependencies or architecture layers.

## 2.5.0 - Verified code cleanup

- Removed an unreachable Pod Terminal pipes fallback while preserving the required PTY behavior.
- Removed unused desktop IPC channels and the obsolete external Pod Shell script generator.
- Removed unused shared migration types, stale restart diagnostics CSS and seven obsolete PowerShell maintenance scripts.
- Completed two independent cleanup passes and retained ambiguous runtime, CSS, dependency and historical documentation owners.
- Reduced maintained code and scripts by 1,120 lines without adding dependencies or changing active product behavior.

## 2.4.5 - Runtime correctness and bounded persistence

- Bound bulk actions to the cluster where they were requested and discard stale confirmations after a cluster switch.
- Prevent one resource view from stopping shared watches used by another view.
- Require real port-forward readiness, scope search cancellation to its own kubectl commands and serialize application shutdown.
- Preserve unreadable cluster configuration, await cluster-owned runtime cleanup and report managed kubeconfig removal failures.
- Rotate the audit log at 20 MiB while retaining the immediately previous segment.

## 2.4.4 - Windows terminal paste correctness

- Removed the competing manual clipboard and host paste paths from Pod Terminal.
- Delegated clipboard input to xterm so one paste produces exactly one WebSocket input message on Windows and macOS.
- Added a renderer contract that prevents duplicate paste handlers from returning.

## 2.4.3 - Cluster namespace and drawer selection correctness

- Stored single and multi-namespace selections independently for every cluster instead of carrying one global selection across contexts.
- Replaced the native operating-system cluster select popup with a themed in-app menu matching the Namespace Selector.
- Restored each cluster's remembered namespaced scope after cluster-scoped navigation while safely falling back to all namespaces for new or invalid selections.
- Added request sequencing so late cluster and namespace responses cannot overwrite the currently active cluster.
- Replaced separate selected row/resource state with one atomic cluster/resource/row target for the resource drawer.
- Hid stale drawer snapshots immediately on identity changes while retaining stable state during auto-refresh of the same object.

## 2.4.2 - Bulk delete feedback cleanup

- Removed the redundant Bulk delete requested/completed status panel and Close button from successful deletion flows.
- Kept optimistic Terminating rows while making table reload the sole success confirmation.
- Kept partial and full failures in the existing copyable ErrorPanel without a duplicate green status panel.
- Reloaded resources after every bulk-delete attempt so fully failed rows do not remain stuck in Terminating.
- Isolated Drain, Cordon and Uncordon status feedback as node-action-only state and removed obsolete result CSS and locale keys.

## 2.4.1 - Drawer stability and YAML cleanup

- Stabilized resource drawer lifecycle around cluster, resource, namespace, name and uid instead of transient row object references.
- Prevented table auto-refresh from restarting active YAML, Describe, Events or Related requests for the same resource identity.
- Preserved active tab, editor draft, search, scroll, focus and drawer geometry while refreshed row data continues to update Summary.
- Removed redundant YAML operation-output cards and Copy output; Reload now uses button feedback while Dry-run and Apply use compact localized status text.
- Preserved actionable Reload, Dry-run and Apply failures in the existing copyable ErrorPanel.

## 2.4.0 - Async action feedback

- Added a shared idle, pending, success and error feedback model for every manual Refresh and Reload action.
- Added minimum pending visibility, duplicate-run protection, deterministic cleanup and a controlled mode for parent-owned loading such as Logs.
- Added localized Updated, Reloaded and failure states with stable button width, semantic colors, accessible names and reduced-motion support.
- Kept timer, Watch and follow-mode refreshes silent while preserving existing API calls, errors, YAML dirty-state and Secret boundaries.
- Added renderer contracts for feedback timing, rejected operations, cleanup, accessibility, reduced motion and all ten required UI surfaces.

## 2.3.2 - Complete color theme system

- Added Midnight Blue, Nord Frost, Forest Teal, Plum Graphite and Warm Mocha themes alongside Light and System.
- Preserved legacy `dark` settings as Midnight Blue and added safe fallback and pre-render restoration for saved themes.
- Centralized application, terminal, interaction, status, scrollbar and resize colors as semantic tokens.
- Added accessible theme preview cards in Settings and synchronized pagination, drawers, terminals, panels and controls with the selected palette.
- Added renderer and release contracts for theme normalization, persistence, System behavior, shared types, token coverage and pagination states.

## 2.3.1 - Namespace selector and dark theme polish

- Made the namespace menu at least as wide as its selector and let it grow to the exact rendered width of the longest namespace without truncation or wrapping.
- Rebalanced the dark theme from near-black to a lighter blue-graphite palette while retaining readable contrast.
- Synchronized Windows and macOS release metadata and artifact names at version 2.3.1.

## 2.3.0 - LLM log privacy and cluster ordering

- Removed Kubernetes current/previous log collection from LLM preview and analysis.
- Added a fail-closed Gateway boundary that rejects legacy LLM payloads containing `logs` or `previousLogs` before provider invocation.
- Documented the security policy: YAML, Describe, Events and Related Resources remain available to LLM analysis, while Kubernetes log streams never enter its context.
- Added persistent manual cluster ordering with drag-and-drop and accessible move up/down controls.
- Added `PUT /clusters/order` with exact-permutation validation, atomic config persistence and audit metadata without kubeconfig paths.
- Added renderer and Gateway contracts for log non-disclosure, order persistence, validation, rollback and accessibility.

## 2.2.0 - Runtime and maintainability hardening

- Upgraded the desktop runtime from Electron 31.7.7 to Electron 43.1.0 (Chromium 150, Node 24.18).
- Upgraded electron-builder to 26.15.3 and Vite to 8.1.4; the final npm audit reports zero known vulnerabilities.
- Added validated local Electron cache reuse to make repeat macOS packaging resilient to download timeouts.
- Updated the Windows versioning script for `vite.config.mts` and removed stale Python/UI workspace paths; added a release contract against regression.
- Split related-resource, WebSocket, App coordination and legacy CSS responsibilities into focused modules without changing public contracts.
- Deferred React 19, TypeScript 7 and other nonessential major dependency upgrades to isolated future work.
- Raised build and CI prerequisites to Node.js 22.12 and retained sandbox/context-isolation/navigation security invariants.
- Kept node-pty 1.1.0 after successful Electron 43 ABI/runtime and macOS packaged PTY validation.
- Updated the Electron recovery helper for the new `@electron-internal/extract-zip` package layout.
- Extracted cluster/config/namespace lifecycle into `useClusterController`.
- Extracted resource navigation and selected-row synchronization into `useResourceNavigation`.
- Extracted bulk delete and Node actions into `useBulkResourceActions` and focused modal components.
- Reduced `PodDrawer` chrome responsibilities and moved table state/persistence into dedicated modules.
- Split the monolithic renderer stylesheet into ordered functional stylesheets with byte-identical cascade output.
- Added a fast `test:renderer` contract suite for controller and state normalization logic.

## 2.1.0 - Architecture and security hardening

- Updated active documentation for the Node-only runtime.
- Extracted resource loading, watch lifecycle and application preferences from `App.tsx`.
- Split ResourceTable column and pagination UI into focused components.
- Introduced ordered token/base stylesheets without changing the visual baseline.
- Made `@kubedeck/shared-types` the shared renderer/main config contract and removed the unused UI workspace.
- Reduced the main renderer bundle from about 716 KB to about 267 KB with lazy chunks.
- Enabled the Electron Chromium sandbox and hardened navigation and Pod Shell IPC validation.

## 2.0.6 - Pod containers and log viewer polish

- Bumped KubeDeck release metadata and package versions to `2.0.6`.
- Added per-container status cubes to the Pods table for multi-container pods.
- Updated Pod readiness normalization to use `spec.containers` when `containerStatuses` are not available yet.
- Changed the Logs viewer to keep each log entry on one line with horizontal scrolling instead of automatic wrapping.
- Updated README, release notes, regression checklist, release verifier and build artifact paths.

## 1.1.2 - Windows portable builder cleanup

- Added a canonical Windows portable builder.
- Updated package:win to use scripts/build-portable-windows.ps1.
- Converted package-windows.ps1 and build.bat into wrappers for the canonical builder.
## 1.1.1 - Related and namespace selector hotfix
- Fixed Related tab diagnostics and relation chips layout so scanned sources and badges render as compact UI elements instead of loose text.
- Preserved the last selected namespaced namespace when navigating to cluster-scoped resources and returning back to namespaced resource sections.
- Bumped application, desktop and backend metadata to 1.1.1.
## 1.1.0 - Local LLM diagnostics

- Added local OpenAI-compatible LLM integration with Settings -> LLM configuration.
- Added a resource drawer LLM tab with manual `Analyze resource`, rerun, copy answer and response metadata.
- Added backend `/llm/status`, `/llm/test` and `/llm/analyze-resource` endpoints.
- Added sanitization and truncation before resource context is sent to the configured local LLM endpoint.
- Bumped application, desktop and backend metadata to 1.1.0.

## Patch 11 - 1.0.5 stabilization gate

- Added `scripts/validate-1.0.5.ps1` as the explicit stabilization gate for the current 1.0.5 line.
- The validation script checks that portable packaging no longer bundles/injects `kubectl.exe`.
- The script can run backend compile/tests, desktop build and optional portable packaging with release-output kubectl verification.
- Updated roadmap/release docs to freeze the current 1.0.5 stabilization stage before starting 1.0.5 refactor work.

## Patch 10 - Related resources topology polish

- Related resources now include richer Pod configuration links: imagePullSecrets, envFrom refs and env key refs for ConfigMaps/Secrets.
- Pod related resources can now show the parent Deployment/CronJob behind ReplicaSet/Job owner chains.
- Service related resources now include EndpointSlices in addition to legacy Endpoints.
- Endpoint and EndpointSlice drawers now link back to their Service and target Pods when Kubernetes provides targetRef metadata.
- ServiceAccount related resources now show token/secret and imagePullSecret links.
- Related tab now has relation summary chips and Copy map for sharing a compact resource topology map.

## Patch 09 - Problems dashboard diagnostics polish

- Added backend problem categories for CrashLoop, image pull, scheduling, node health, storage/volume, probe, restart and deployment availability issues.
- Problems summary now includes category and kind counts for faster triage.
- Problems UI now has a Category filter, category column and top priority problem cards.
- Priority problem cards can open the affected resource and copy a compact diagnostics block.
- Warning Events now carry target resource locators when Kubernetes provides involved object metadata, so opening a problem jumps to the affected resource instead of the Event row where possible.

## Patch 08 - Bulk delete result panel polish

- Added a dedicated bulk-delete result panel outside the confirmation modal.
- The result panel shows total, deleted and failed resource counts after the background delete finishes.
- Failed resource details are displayed inline without turning partial success into a global error banner.
- Added Copy result for sharing the full success/failure summary.

## Patch 07 - Cleanup and roadmap alignment

- Aligned roadmap/release docs with the already completed watch/cache/WebSocket, Deployment logs, Describe scroll and kubectl unbundling work.
- Updated resource cache comments/status text so they no longer describe resource polling as cache-disabled.
- Removed stale in-modal bulk-delete result state and CSS now that bulk delete closes immediately and reports status outside the modal.
- Verified the resource action audit path in the current source; it records one success event per successful action.

## Patch 06 - Watch WebSocket live refresh

- Added a backend WebSocket event stream for parsed `kubectl watch` events.
- The active resource table now auto-starts/reuses a watch and schedules a silent refresh when matching watch events arrive.
- HTTP polling remains the fallback if WebSocket or watch startup fails.

## 1.0.5 - controlled resource list cache step

## Patch 05 - Watch-to-cache invalidation

- Connected backend `kubectl watch` output to `ResourceSnapshotCache` invalidation.
- Watch commands now request Kubernetes watch event envelopes with `--output-watch-events=true`.
- Parsed watch events invalidate affected resource-list cache entries for the concrete namespace and `all` namespace snapshot.
- Watch diagnostics now expose cache event and cache invalidation counters per watch session.
- WebSocket live updates are still a future step; current UI polling remains the safe fallback.

## Patch 03 - Watch diagnostics UI

- Added Settings diagnostics UI for backend kubectl watch sessions.
- Added frontend API methods and TypeScript types for watch status/start/stop/stop-all.
- Watch diagnostics can start a watch for the active cluster, show pid/status/stdout/stderr counters, display output/error tails and stop one or all watch sessions.
- Watch diagnostics remain visible in Settings; watch output is now connected to cache invalidation, while WebSocket live updates are still a future step.
- Updated stale cache and portable-kubectl help text in RU/EN locales.

## Patch 02 - Portable kubectl unbundling

- Removed bundled `kubectl.exe` from Electron portable `extraResources`.
- Stopped forcing the backend to use packaged `resources/bin/kubectl.exe`.
- Removed build-time SHA256 enforcement for root-level `kubectl.exe` because the portable artifact no longer includes kubectl.
- Updated docs and missing-kubectl guidance to require Settings path or PATH-based kubectl resolution.


### Watch manager foundation

- Added backend `watch_manager.py` foundation for future Kubernetes watch integration.
- Added diagnostic endpoints to start, stop and inspect kubectl watch processes without connecting them to UI live updates yet.
- Added graceful backend shutdown cleanup for running watch processes.
- Watch output is not connected to resource cache or WebSocket updates yet.
- Existing polling/resource tables remain unchanged.


- Added controlled read-through cache support for `/clusters/{cluster_id}/resources/{resource}` responses.
- Resource list cache is short-lived: 15 seconds.
- Manual/live resource loads bypass cached reads and refresh the cached snapshot.
- Silent auto-refresh may reuse a fresh cached snapshot to reduce repeated `kubectl get` calls.
- Existing action/YAML/cluster invalidation helpers now clear these resource list snapshots.
- Resource cache diagnostics now report `foundation+discovery+resource-list` mode and resource-list TTL.
- Watch/WebSocket remain disabled; package manifests, lockfile and dependencies remain unchanged.


## 1.0.5 - discovery cache step

- Added read-through backend cache for `kubectl api-resources --verbs=list -o wide`.
- Resource definitions, global search CRD discovery and CRD instance discovery now share the visible resource cache foundation.
- CRD mutations and YAML apply of CRD definitions invalidate discovery cache.
- Main resource tables still bypass cache; watch/WebSocket remain disabled.

## 1.0.5 - YAML dynamic drawer layout hotfix

- Fixed the drawer grid layout so the tab content occupies the remaining drawer height instead of an auto-sized row.
- Restored dynamic YAML editor sizing: the YAML editor now grows/shrinks with the drawer/window height and keeps scrolling inside the editor.
- Kept the main resource table scrollbar fix and did not change backend, package manifests, or dependencies.

### 1.0.5 YAML drawer layout hotfix

- YAML tab now uses the drawer fill layout, like Logs and Terminal, so the drawer itself does not create an extra vertical scrollbar.
- YAML editor now flexes into the remaining drawer height and keeps scrolling inside the editor area.
- Main resource table layout, Settings, Problems, Secrets, Logs, backend APIs, dependencies and version remain unchanged.


### 1.0.5 main resource layout hotfix

- Removed the extra outer scrollbar from resource-table pages by making the main resource panel a non-scrolling flex container.
- Kept internal table scrolling inside the virtual table area and preserved scrolling for Settings, Problems, Audit, Help, and other non-table pages.

### 1.0.5 cache invalidation helpers

- Added backend resource cache invalidation helpers for future cached resource lists.
- Resource actions now invalidate affected resource snapshots after successful delete/restart/redeploy/scale operations.
- YAML apply now invalidates affected snapshots; unknown custom-resource kinds clear the cluster cache safely.
- Cluster removal clears cached snapshots for that cluster.
- Added backend tests for targeted invalidation, workload-related pod/replicaset invalidation and broad YAML apply fallback.
- Current resource polling is still not switched to cache; watch/WebSocket remains disabled.
- No frontend, dependency, package-lock, or version changes.

### 1.0.5 non-blocking delete status hotfix

- Backend delete actions now call `kubectl delete ... --wait=false` so the API returns after Kubernetes accepts deletion instead of waiting for graceful termination to finish.
- Pod rows with `metadata.deletionTimestamp` are displayed as `Terminating` instead of `Running`.
- Bulk delete marks selected rows as `Terminating` immediately while the background delete requests are running.
- Updated delete/restart command previews to show `--wait=false`.
- Added a backend normalizer test for terminating pods.
- No dependency, package-lock, or version changes.

### 1.0.5 bulk delete confirmation UX

- Bulk delete confirmation now closes immediately after Confirm is clicked.
- Deletions continue in the background so the modal no longer looks stuck while Kubernetes waits for graceful termination.
- Added a main-panel status message for requested/completed bulk delete operations.
- Partial failures are surfaced through the existing ErrorPanel with the failed resource list.
- No backend API, dependency, package-lock, or version changes.


### 1.0.5 delete/restart confirmation UX

- Resource action confirmation modals now close immediately after Confirm is clicked.
- Long-running Kubernetes delete/restart operations continue in the background and update the drawer status when they finish or fail.
- This avoids making pod delete/restart confirmations look frozen while Kubernetes waits for graceful termination or controller reconciliation.

# KubeDeck 1.0.5 documentation snapshot patch

- Aligned README, security notes, release checklist and 1.0.5 plan with the current post-refactor behavior.
- Documented that Terminal, Restart, Redeploy, Scale and YAML Apply no longer require manual typed-name confirmation in the UI.
- Documented current packaging behavior: packaging does not repair npm dependencies automatically.
- Added roadmap item to remove bundled/root-level `kubectl.exe` from the portable build and rely on PATH/configured kubectl.
- Added architecture notes for the backend module split, Secrets viewer, Deployment logs and resource cache foundation.
- No application code, dependency, package-lock, backend API, or version changes.

# KubeDeck 1.0.5 resource cache foundation patch

- Added a thread-safe backend resource snapshot cache foundation for the future watch/cache/WebSocket architecture step.
- Added `/resource-cache/status` and `/resource-cache/clear` diagnostic endpoints.
- The cache is intentionally not used by current resource polling yet, so UI behavior remains unchanged.
- Added backend tests for cache set/get/expiry/clear behavior.
- No frontend, dependency, package-lock, or version changes.

# KubeDeck 1.0.5 deployment logs patch

- Added Deployment-level Logs tab support that aggregates logs from every pod selected by the Deployment selector.
- Added Deployment log pod/container filters, bounded follow refresh, previous logs, timestamps, copy, and download support.
- Added backend Deployment log target discovery with matchLabels and matchExpressions selector support.

# Changelog

### 1.0.5 bulk actions hardening
- Bulk delete now shows the full target list in a scrollable preview instead of truncating after a few rows.
- Added resource and namespace scope metadata plus a Copy list action to the bulk delete confirmation.
- Bulk delete now collects per-resource failures and keeps the modal open with a partial result report instead of hiding failed items behind a single error.
- No backend API, dependency, package-lock, or version changes.

### 1.0.5 CRD instances UX
- Marked CustomResourceDefinition objects as view-only in the drawer.
- Hid direct delete/edit actions for CRD definitions while keeping YAML/Describe readable.
- Enabled delete action for CRD instances opened from the CRD sidebar, subject to Kubernetes RBAC.
- Added a CRD instance notice and better table columns for custom resources.
- Added API Version to generic resource summaries.

### YAML toolbar labels
- Shortened YAML toolbar actions: `Reset draft` -> `Reset`, `Reload from cluster` -> `Reload`.
- Kept the full explanations in button tooltips.
- No behavior, backend, dependency, package-lock, or version changes.

### Layout repair
- Restored the refactored PodDrawer layout after YAML drawer experiments.
- Kept drawer/resource tabs scrollable without forcing the drawer off-screen.
- Rebalanced YAML editor height so it stays usable without turning into a tiny block.

## 2026-06-02 вЂ” 1.0.5 Secret tab resource-text hotfix

- Fixed TypeScript build error in `PodDrawer.tsx` after adding the Secret tab.
- Secret tab is now excluded from the generic YAML/Describe `resourceText()` loader.
- No backend API, dependency, package-lock, or version changes.


### 1.0.5 Secrets viewer

- Added a Secret drawer tab for Kubernetes Secrets.
- Secret keys are listed without decoded values by default.
- Individual keys can be revealed, hidden, copied, and auto-hidden using the configured reveal timeout.
- Secret reveal/copy actions write audit metadata without storing secret values.

### 1.0.5 command preview UX

- Added reusable command preview blocks with a Copy command action.
- Resource action confirmations now show a dedicated kubectl command preview panel.
- YAML apply confirmation now shows the apply command preview.
- Error panels now redact kubeconfig and token/password-like arguments before displaying or copying command previews.

### Build hotfix note

- Rolled desktop dependency graph back to the stable 1.0.2 toolchain while keeping application version 1.0.5.
- Packaging no longer attempts to repair npm dependencies automatically; run npm install/ci explicitly before packaging.


## 1.0.5

- package script now validates required npm build executables and reinstalls dependencies if node_modules is incomplete.

### Dependency cleanup

- Updated Electron, electron-builder, Vite, @vitejs/plugin-react, and TypeScript dependency lines.
- Regenerated `package-lock.json` after controlled dependency updates.
- Removed the npm audit findings present in the 1.0.2 dependency graph.
- Kept runtime behavior, Kubernetes polling, UI timer behavior, confirmation flows, and backend APIs unchanged.

### Validation

- `npm audit` reports zero vulnerabilities.
- `npm run typecheck` passes.
- `npm run build` passes.
- Backend compile and tests pass.

## 1.0.2

### UI timers

- Added a frontend-only UI clock that ticks every second without increasing Kubernetes polling frequency.
- Resource table `Age` columns now update locally every second between backend refreshes.
- Drawer summary `Age` now renders as a live elapsed duration.
- Drawer event timestamps now render as live `ago` durations with the original timestamp preserved in the tooltip.

### Versioning

- Updated root, desktop, shared packages, backend metadata, About/Help fallback, and README release path to `1.0.2`.

## 1.0.1

### Security / safety

- Added backend-enforced typed confirmation for YAML apply.
- Limited YAML apply to one Kubernetes object per request.
- Added YAML target parsing before `kubectl apply`.
- Added typed confirmation UI for restart/redeploy/scale resource actions; delete keeps the standard confirmation dialog without typed resource-name entry.
- Added typed confirmation before opening pod terminal sessions.
- Added WebSocket-side pod-name confirmation for terminal sessions.

### Packaging

- Added `kubectl.exe.sha256`.
- Windows packaging now verifies bundled `kubectl.exe` against `KUBEDECK_KUBECTL_SHA256` or `kubectl.exe.sha256`.
- Pinned Python runtime dependencies.
- Added `requirements.lock.txt`.

### Versioning

- Updated root, desktop, shared packages, backend metadata, About/Help fallback, and README release path to `1.0.1`.

### Tests

- Added backend tests for confirmation validation, YAML apply parsing, multi-document blocking, and `NO_PROXY` merge logic.

### Known notes

- Full Windows portable packaging must still be smoke-tested on Windows.
- `npm audit` reports dependency vulnerabilities in the current Electron/build dependency graph; this requires separate dependency review because automatic fixes may introduce breaking changes.

### 1.0.5 packaging hotfix

- Avoid running `npm ci` a second time from `scripts/package-windows.ps1` when `node_modules` already exists.
- Keep packaging deterministic while reducing exposure to transient npm CLI failures during the portable build step.
## 1.0.5 - YAML drawer visible editor hotfix

- Restored visible YAML editor content after the drawer fill-layout change.
- Kept the drawer outer scrollbar suppressed while allowing YAML to scroll inside the editor.
- Did not change backend, dependencies, package manifests, or application version.
