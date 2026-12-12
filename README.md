# Mini_project_skill_swap

SkillSwap — **Logic and Rule Engine** (Course Code: `24EBCP302`, Mini Project, Semester V, Department of Computer Applications (BCA), KLE Technological University).

This repository holds the core business-rule controllers and Gate review documentation for the **Logic and Rule Engine** of **SkillSwap** (Student Skill Exchange and Credit Ledger System).

---

## Overview & Responsibilities

- **Credit Pricing & Atomic Settlement:** Compute required credits (`Math.round(durationHours * creditsRate)`), enforce learner balance checks, prevent double spending via compare-and-set (`Session.findOneAndUpdate`), and apply compensating rollback on ledger write failure.
- **Request & Session State Transitions:** Manage exchange requests (`pending` -> `accepted` / `rejected` / `cancelled`) and sessions (`scheduled` -> `completed` / `cancelled`).
- **Skill Marketplace Rules:** Enforce `creditsPerHour` bounds (`5..50`), bounded pagination (`limit <= 50`), regex-escaped search, and category/proficiency enum validation.
- **Assessment Grading & Certificates:** Grade in-file MCQ banks with a `70%` pass threshold and issue certificates with verification IDs generated via `crypto.randomBytes`.
- **Complementary-Skill Matching & Study Groups:** Perform bidirectional substring matching between offered and wanted skills (`Set` de-duplication) and enforce study-group rules.
- **Dashboard Analytics:** Aggregate earned/spent credits, hours, distinct students helped (`Set`), partner/teacher breakdowns (`Map`), average ratings, and activity feeds.
- **Video-Room Lifecycle:** Manage room creation, join/idempotent leave, call-ring timers (`Map`), duration calculation, and closing of linked session rooms.

**Technologies:** Node.js (ES modules), Express controllers, JavaScript built-ins (`Array`, `Set`, `Map`, `reduce`/`filter`/`sort`), Mongoose atomic operators (`$gte`, `findOneAndUpdate`), Node `crypto`.

---

## Repository Structure

```text
Mini_project_skill_swap/
├── README.md
├── README.txt
├── backend/
│   └── controllers/
│       ├── assessmentController.js
│       ├── connectController.js
│       ├── dashboardController.js
│       ├── requestController.js
│       ├── sessionController.js
│       ├── skillController.js
│       ├── videoRoomController.js
│       └── walletController.js
└── docs/
    ├── 02_Engine2_Logic_and_Rule_finalReport.docx
    ├── Logic_Rule_Gate_0_Updated.docx
    ├── Logic_Rule_Gate_1_Updated.docx
    ├── Logic_Rule_Gate_2_Updated.docx
    ├── Logic_Rule_Gate_3_Updated.docx
    ├── Logic_Rule_Gate_4_Updated.docx
    └── Logic_Rule_Gate_5_Updated.docx
```

---

## Backend Controllers (`backend/controllers/`)

| File | Responsibility |
| --- | --- |
| `sessionController.js` | Session lifecycle (`list`, `complete`, `cancel`, `reschedule`, `rate`) and atomic credit settlement with compare-and-set lock and rollback |
| `requestController.js` | Exchange-request lifecycle (`create`, `accept`, `reject`, `cancel`), credit calculation, and linked `Session` / `VideoRoom` creation |
| `walletController.js` | Wallet balance overview and paginated credit-ledger feed |
| `assessmentController.js` | Skill MCQ assessment grading (`70%` pass mark), certificate issuance, and public verification |
| `dashboardController.js` | Teacher/learner dashboard aggregation (`reduce`, `Set`, `Map`, sorted activity feed) |
| `skillController.js` | Skill marketplace CRUD with clamping (`5..50` credits/hr), bounded pagination, and regex-safe search |
| `connectController.js` | Student search, `getComplementarySkills` matching, connections, and study-group management |
| `videoRoomController.js` | Video-room creation/join/leave, ring timers (`Map`), duration tracking, and linked room cleanup |

---

## Documentation (`docs/`)

| Document | Description |
| --- | --- |
| `02_Engine2_Logic_and_Rule_finalReport.docx` | Complete Gate 0–4 Documentation & Final Engine 2 Report |
| `Logic_Rule_Gate_0_Updated.docx` | Gate 0 / Review 1 — Problem Feasibility & Scope |
| `Logic_Rule_Gate_1_Updated.docx` | Gate 1 / Review 2 — Requirements Baseline & Traceability |
| `Logic_Rule_Gate_2_Updated.docx` | Gate 2 / Review 3 — Technical Design & Interfaces |
| `Logic_Rule_Gate_3_Updated.docx` | Gate 3 / Review 4 — Engine Readiness, Build & Testing |
| `Logic_Rule_Gate_4_Updated.docx` | Gate 4 / Review 5 — System Validation, KPI Closure & Report |
| `Logic_Rule_Gate_5_Updated.docx` | Gate 5 — Final Engine Consolidation & Sign-off |

---

## Integration Note

As documented in [README.txt](./README.txt), this repository contains the extracted **Logic and Rule Engine** components and documentation. It relies on the full SkillSwap application's project-level configuration (`package.json`, `.env`), Mongoose models (Data-and-Integrity engine), and routes/middleware/socket utilities (`utils/socketService.js`, `utils/roomAuth.js`, `backend/routes/*.js` from the Interface-and-Access engine) to run as a complete service.
