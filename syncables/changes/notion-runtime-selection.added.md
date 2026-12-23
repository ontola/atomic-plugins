`readSelection` now carries Runtime Schemas: for a resource that declares
`x-runtime-schema`, each observation has `runtime` (its members interpreted
against its describer's class, as `readCollections` gives `runtimeMembers`)
and the result has `describers`. The describer reads go through the
selection's transport and budget, and `compileReadSelection(...).allows`
accepts them (`validateDescriberRead`: a GET of the document's own origin
whose path matches a describer's identity template, without query or body).
A describer that cannot be read is in the new `warnings`, not in `errors`:
the records were read and stay complete, and their `runtime` says `noClass`.
`deriveRuntimeClass`, `readRuntimeMembers`, `runtimeSchemasOf` and the type
`RuntimeSchema` are exported from `syncables` and `syncables/browser`.
Resources without a runtime schema read exactly as before.
