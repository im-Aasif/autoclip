# Vue workspace • migration preview

`npm ci && npm run dev` on 5174. Run React on 5173 for full Review, API on 8000. Vue handles Campaigns (`/campaigns`, when enabled), Settings (`/settings`), import (`/`), Projects (`/projects`), progress (`/jobs/:jobId`) and source preview (`/jobs/:jobId/clips`). `npm run build` writes only local dist. Both clients use frontend/src/api.ts.

## Desktop wireframes (px)

Projects: 56 masthead → Projects / Refresh / New project → recent jobs.

```
width   gutters    source            status    created   open
1024    32 each    1fr               144       184       104
1280    32 each    1fr               144       184       104
1440    80 each    1fr               144       184       104
```

Review: 56 masthead → independently scrolling panes → 64 action bar.

```
1024 | ranks 248 | source + timeline 776 | Details overlay 320
1280 | ranks 248 | source + timeline 712 | Details 320
1440 | ranks 288 | source + timeline 800 | Details 352
     | selected title                    | Reject Keep Export |
```

Below 900 use a stacked list and player. Inspector target tabs: Details / Edit / Captions. Until mutation parity, a single link opens React for decisions and exports; preview shows original media, not rendered framing. Tokens: charcoal canvas and raised surfaces, mint for active selection and primary actions, 14px body, 13px metadata, 8px spacing grid.
