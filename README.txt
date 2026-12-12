ENGINE: LOGIC AND RULE ENGINE
Repository name: Logic-and-Rule-Engine
Domain: Data Structures and Algorithms (core application logic / business rules)
Technologies: Node.js (ES modules), Express controller functions, JavaScript built-ins (Array, Set, Map,
reduce/filter/sort), Mongoose atomic operators ($gte, findOneAndUpdate), Node crypto.

1. PURPOSE
Holds the business rules of SkillSwap: how credits are priced and settled, how skills and requests are
validated and moved through their states, how assessments are graded, how students are matched, and how
dashboard statistics are computed.

2. RESPONSIBILITIES
- Credit pricing and atomic settlement (no double spending, rollback on failure).
- Exchange-request and session state transitions (pending -> accepted/rejected/cancelled; scheduled -> completed/cancelled).
- Skill rules (creditsPerHour clamped to 5..50, pagination bounds, regex-safe search).
- Assessment grading and certificate issuance (70% pass mark).
- Complementary-skill matching between students and study-group rules.
- Dashboard aggregation (totals, averages, progress %).
- Video-room lifecycle rules (ring timers, idempotent leave, closing rooms linked to sessions).

3. FILES - PRIMARY (classified to this engine)
  - backend/controllers/sessionController.js
      Session lifecycle (list, complete, cancel, reschedule, rate). completeSession settles credits atomically: compare-and-set lock on Session.findOneAndUpdate, learner debit guarded by {skillCredits: {$gte: credits}}, compensating rollback if the ledger write fails, 409 on duplicate settlement. Core of the credit-ledger rules.
  - backend/controllers/requestController.js
      Exchange-request lifecycle (create, accept, reject, cancel). Computes required credits = Math.round(durationHours * creditsRate), checks learner balance, and on accept creates the linked Session and VideoRoom.
  - backend/controllers/walletController.js
      Wallet overview and paginated ledger feed (balance, transactions, earned/spent summaries) with bounded pagination.
  - backend/controllers/assessmentController.js
      Skill-assessment engine: in-file MCQ question banks per skill, answer normalisation, scoring (Math.round(correct/total*100)), 70% pass rule, certificate issuance with generated verification ID (crypto.randomBytes), public certificate verification.
  - backend/controllers/dashboardController.js
      Teacher/learner dashboard aggregation: reduce() totals (credits, hours), Set for distinct students helped, Map for partner/teacher grouping, average rating, progress percentage capped at 100, Array.sort on merged activity timestamps.
  - backend/controllers/skillController.js
      Skill marketplace CRUD with rule enforcement: creditsPerHour clamped to 5..50, bounded pagination (limit<=50), regex-escaped search, category/proficiency enum checks.
  - backend/controllers/connectController.js
      SkillSwap Connect: student search, complementary-skill matching (getComplementarySkills: bidirectional case-insensitive substring match of offered vs wanted skills, using Set de-duplication), connection requests, canonical connections, study groups with join codes, invitations, member removal.
  - backend/controllers/videoRoomController.js
      Video-room business rules: room creation/join/leave, ring timers (module-level Map callRingTimers), group/direct/exchange-session rooms, duration calculation, idempotent leave, closing of linked rooms. Largest file in the project (1429 lines).

4. SHARED / PROJECT-LEVEL FILES NOT INCLUDED
  This ZIP holds only this engine's own files. Project-level files (root and backend package.json,
  package-lock.json, .gitignore, .env.example) are NOT included; they stay with the original project.
  Dependencies are documented in section 3/5 and in the original package.json files. Never commit a real .env.

5. DATA STRUCTURES / ALGORITHMS ACTUALLY IMPLEMENTED
- Set: de-duplication of offered/wanted skills (connectController), distinct students helped (dashboardController).
- Map: partner/teacher aggregation (dashboardController), call-ring timers keyed by room (videoRoomController).
- Arrays with filter/map/reduce/sort: totals, averages, merged activity feed sorted by timestamp.
- Matching: getComplementarySkills() - for every offered skill, a linear scan of the other student's wanted
  skills using normalised substring comparison in both directions; O(n*m) per pair.
- Rule/decision logic: if/else guards for ownership, status and balance; status values act as a simple state machine.
- Atomic compare-and-set + compensating rollback for ledger consistency (concurrency control).
- Arithmetic rules: Math.round(duration * creditsRate), Math.min/Math.max clamping, percentage scoring.
HONEST NOTE: the project does NOT contain hand-written classic data structures (linked lists, trees, graphs, heaps)
or hand-written sorting/searching algorithms. Sorting and searching are mostly delegated to MongoDB
(.sort(), regex queries) and to JavaScript built-ins. This README describes only what exists.

6. CONNECTIONS TO THE OTHER ENGINES
Cross-engine dependencies (imports found in the code):
- Data-and-Integrity: every controller imports Mongoose models (User, Session, CreditTransaction, Skill, ExchangeRequest,
  Certificate, Connection, ConnectionRequest, StudyGroup, VideoRoom, MeetingParticipant, Notification, CallSession, Meeting).
- Interface-and-Access: controllers import utils/socketService.js (emitToUser/emitToRoom/emitToGroup/isUserOnline) and
  utils/roomAuth.js; they are exposed to the browser by backend/routes/*.js (Interface) behind authMiddleware.
- Testing-and-Validation: these controllers are exercised by test-full-platform, test-ledger-and-security,
  test-assessment-certificate, test-connect, test-e2e-workflow and test-video-rooms.

7. CONTRIBUTION TO THE PROJECT
This engine is what makes the application a credit-ledger system rather than a plain CRUD app.

8. IMPLEMENTATION STATUS
Implemented and, per PROJECT_STATUS.md, covered by the project's own test scripts. Video conferencing is only
partially working on the public meet.jit.si server (documented by the project itself).

9. MISSING COMPONENTS / LIMITATIONS / CLASSIFICATION UNCERTAINTY
- No classic hand-written DSA (see section 5).
- Controllers combine HTTP handling, business rules and Mongoose queries in one file; they cannot be split
  without rewriting, which the extraction rules forbid. They are filed here because rules dominate, but they are
  also API handlers (Interface) and data-access code (Data).
- connectController.js and videoRoomController.js are the least clear-cut (large, mixed rule/API/DB/real-time code).
- This repository is not runnable alone: it needs the models (Data) and socketService/roomAuth (Interface).

HOW THE FOUR ENGINES ASSEMBLE INTO THE FULL APPLICATION
  The four repositories were cut from ONE application (SkillSwap - Student Skill Exchange and
  Credit Ledger System, React + Node/Express + MongoDB). Files keep their ORIGINAL relative paths, so
  copying the four folders on top of each other reproduces the original project layout.
  Imports between engines are real and are listed under "Cross-engine dependencies".
  Secrets: the original backend/.env, certs/ (TLS private key), backend/data/db (MongoDB data files),
  node_modules, .git and frontend/dist were NOT copied. To run the full app, use the original project's
  package.json files and create your own backend/.env (never commit it).
