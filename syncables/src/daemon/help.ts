export const DAEMON_HELP = `
macOS storage connector:
  syncables macos --directory ICLOUD_DRIVE --config-dir PRIVATE_DIRECTORY --owner OWNER
    [--photos] [--write] [--connector-port 9890]
  syncables copy --source LOCAL_FILE --path DESTINATION_PATH --collection macos/personal/transfers --config FILE
  syncables send --collection macos/personal/transfers --config FILE
copy stages content and queues a durable operation. send performs the local write.
Inventory reads metadata. Cloud upload status is reported separately in transfers.

Local Syncables (experimental; PostgreSQL, Node 22.11+; Git for import/export only):
  syncables login --config FILE [--write]
  syncables import-connection-grant --config FILE  (grant JSON on stdin)
  syncables create --collection ALIAS --input JSON_FILE --config FILE [--edit-id UUID]
  syncables edit ITEM_ID --collection ALIAS --at REVISION --input JSON_FILE --owned --config FILE
  syncables delete ITEM_ID --collection ALIAS --at REVISION --config FILE
  syncables edits --collection ALIAS --config FILE
  syncables send --collection ALIAS --config FILE [--interactive]
    [--connection-grant-stdin]
  syncables cancel-edit EDIT_UUID --collection ALIAS --config FILE
  syncables adopt-edit EDIT_UUID --created-id ITEM_ID --collection ALIAS --config FILE [--interactive]
  syncables keep-both EDIT_UUID --collection ALIAS --config FILE
  syncables logout --config FILE
  syncables sync --config FILE [--collections platform/account/name,...] [--interactive]
    [--connection-grant-stdin]
    [--message "Why this sync is being run"]
  syncables daemon --config FILE [--collections platform/account/name,...] [--interactive]
    [--message "Intent attached to each successful snapshot in this process"]
  syncables atomic-peer --config FILE [--collections platform/account/name,...]
    --peer-binary /absolute/path/syncables-atomic-peer --peer-directory PRIVATE_DIRECTORY
    --signer-file PRIVATE_EXPORTED_ATOMIC_SECRET_FILE --reader atomic:agent:ID[,ID]
    [--peer-port 9901] [--at REVISION|tag:NAME] [--projection-contract FILE]
  syncables checkout --config FILE [--collections platform/account/name,...]
  syncables braid --config FILE --collections platform/account/name,...
    [--braid-port 9888] [--braid-origin https://reader.example] [--braid-view raw|atomic]
  syncables migrate git --config FILE [--source LEGACY_ARCHIVE]
  syncables export git --config FILE --subtree platform/account/collection[/ENCODED_ITEM_ID]
    --output NEW_DIRECTORY [--branches all|current] [--at REVISION|tag:NAME]
  syncables ui --config FILE [--manage] [--collections platform/account/name,...] [--browser-port 9889] [--interactive]
  syncables status --config FILE
  syncables browse [platform[/account[/collection[/item-id]]]] --config FILE
    [--at COMMIT|tag:NAME] [--filter /json/pointer=JSON_SCALAR]
    [--order-by /json/pointer[:asc|:desc]] [--page 1 --page-size 50]
  syncables file-duplicates --config FILE [--collections platform/account/name,...]
  syncables history [ITEM_ID] --collection platform/account/name --config FILE
    [--subject RESOURCE_OR_SCHEMA_IRI] [--at COMMIT|tag:NAME]
  syncables resource IRI --collection platform/account/name --config FILE [--at COMMIT|tag:NAME]
  syncables tag NAME --collection platform/account/name --config FILE [--at COMMIT|tag:NAME]

Provider writes require collection writes.enabled; replacement additionally requires
allowReplacement and --owned. Queue commands are local; only send dispatches writes.
Input is the complete desired writable JSON object. Keep edits create a new note
and permanently delete the old one, losing unsupported metadata. Uncertain creates
are held for explicit adoption, never reposted. See docs/daemon-writes.md.

login stores device tokens in macOS Keychain. --interactive performs a new
browser-approved login and keeps tokens only in this foreground process.
For IAP interactive sync/send, add --connection-grant-stdin and select exactly
one remote connection. After approval, stderr prints SYNCABLES_CONNECTION_GRANT_BINDING
plus public session/connection JSON. Pipe its matching owner-issued sealed grant
on stdin (8 KiB, 30 seconds). No Keychain item is read or written, and this
ephemeral session is revoked when the operation finishes or fails. send requests
fresh write approval; sync remains read-only. Existing modes are unchanged.
ui starts a read-only local data browser and prints its private browser link.
It shows saved snapshots, search and record JSON, plus grant-approved connections
and recorded sync times/errors. Existing login or --interactive enables discovery.
Owner signing stays in the existing local approval bridge. status, browse,
history, resource and tag use only local data. checkout exposes existing snapshots
as ordinary working folders from PostgreSQL without authentication or refetching.
Existing Git users must run migrate git first; original repos remain untouched.
Folders use workspaceDirectory (default ./workspace), separate from old Git worktrees.
Exports are normal Git repos, preserve ancestry/messages/branches/tags, and require a new destination.
Subtrees currently select one collection or item; cross-collection composed histories are future work.
Successful OpenAPI syncs update these folders automatically. Local edits block updates. browse returns a commit to pin
subsequent pages; resource resolves schemas through the same command at --at.
File inventory collections list metadata for Dropbox, Google Drive and iCloud Drive.
file-duplicates compares their published inventories. See docs/file-inventory.md.
history returns commit messages, timestamps and parents; use either ITEM_ID
or --subject IRI. --message is stored permanently in PostgreSQL history and Git exports; keep secrets out.
atomic-peer serves all configured collections by default as one native drive,
with account folders and collection tables, via the separately built companion.
It follows accepted PostgreSQL revisions, uses the explicitly selected
owner signer, and rejects incoming writes. --collection selects one collection;
--collections selects several. --at requires one selected collection.
Original JSON stays in PostgreSQL. Explicit embedded-resource declarations
produce links; other compound values stay JSON. --projection-contract FILE
applies a source-hash-bound projection overlay without another provider read.
Use a new projection directory when upgrading from the JSON-wrapper prototype.
See docs/atomic-peer.md for representation and native build instructions.
Webhook relay: loopback POST /webhooks/ENCODED_COLLECTION_ALIAS, Bearer
SYNCABLES_WEBHOOK_TOKEN, x-syncables-delivery-id. See docs/daemon.md.
Braid: separate read-only loopback listener over accepted PostgreSQL snapshots,
GET /collections/ENCODED_COLLECTION_ALIAS with Bearer SYNCABLES_BRAID_TOKEN.
Set a dedicated 32–256 character token. Add Subscribe: true for live snapshots;
reconnect with the last Version as Parents. HTTP 409 / Braid-Reset: true means
request a fresh snapshot without Parents. No provider login or writes occur.
`;
