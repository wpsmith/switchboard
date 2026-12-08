The G15 errors aren't random, so I'm treating the whole group as unreliable:
- **Where they are:** the inventory micro-frontend rows are 73% wrong, and the framework and front-end test rows are 60% wrong.
- **What kind of errors:**
  - test counts inflated, for example "200+" where the code has 23
  - request and response shapes that don't exist
  - wrong claims about which permissions are used
  - framework settings the code never reads
- **Invented outright:** 7 items, including two AWS credential settings and an OpenTelemetry setting that the framework never references, an OpenSearch batch setting that doesn't exist, and a search-index option that isn't in the mapping. They're now marked invalid, and 67 story changes are queued to remove or correct what depended on them, mainly in Extensions, Cross-cutting and Work Management.

**G15 needs a full row-by-row pass, and so does every story that cites G15.** That's about 1,200 rows. It explains a lot: G15 was extracted late from the "additions" repos, and Extensions' inventory stories lean on it heavily.

Two groups are in so far:

| Group | Sample wrong | Full pass? |
|---|---|---|
| G15 + G12 catalogs | 45% (36 of 80) | Yes |
| P2 citations (AR, LS, IN, PR, IA, TA) | 3% wrong text, plus 5% from ambiguous file names | Yes, for the text |

Eight packages are still running: four catalog groups, three citation groups, and the 409 unparsed IDs. Once they report, I'll set up round 2 in one go:
- a full row-by-row pass of every catalog group above 3%, starting with G15
- a full claim-by-claim pass of the stories in every context above 3%
- the queued story changes, applied context by context
- the script that fixes the 9,069 ambiguous file-name citations

After that, I'll re-run every mechanical check and gate, and measure accuracy again on fresh samples. I'll report the measured numbers, whatever they turn out to be.