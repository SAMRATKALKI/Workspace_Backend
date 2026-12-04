# WorkSpace

**A desktop Cognitive Discipline System for serious students.**

> "Discipline is a skill that can be trained. WorkSpace is the training ground."

---

## Why WorkSpace Exists

Most productivity tools fail serious students because they focus on *motivation* rather than *discipline*. Gamified habits, colorful dashboards, and easy dopamine-driven streak counters create an illusion of productivity while leaving students distracted, anxious, and inconsistent.

Serious preparation — whether for JEE, NEET, civil services, or software placement season — requires deep, uninterrupted focus. It demands structure, honest self-assessment, and showing up even when you don't feel like it.

WorkSpace was built to enforce **Discipline over Motivation**. It is not a timer; it is the system that holds you accountable to yourself. It treats study sessions not as blocks of time to check off, but as deliberate training designed to expand your daily cognitive capacity.

---

## Product Overview

WorkSpace is a distraction-free desktop application that establishes a focused environment on your computer. When you initiate a session, WorkSpace blocks out the noise, tracks your active cognitive engagement, and demands honest reflection when you finish. By capturing qualitative feedback and mapping it against your daily baseline goals, it highlights hidden behavioral patterns and shows you exactly where your focus is slipping.

---

## Interface Preview

Here is a preview of the WorkSpace experience, from initial landing to deep analytical insights.

### Landing & Onboarding
The journey begins with an immersive, dark-themed experience tailored for distraction-free navigation.

![Landing Page](screenshots/landing_page.png)

![Analytical Page](screenshots/analytical_page.png)

Before stepping into the workspace, you authenticate and complete a 4-step baseline calibration:

![Authentication Page](screenshots/auth_page.png)

![Onboarding Step 1](screenshots/onboarding_page.png)

![Onboarding Step 2](screenshots/onboarding_page2.png)

![Onboarding Step 3](screenshots/onboarding_page3.png)

![Onboarding Step 4](screenshots/onboarding_finalpage.png)

### Timetable Sheet Page

![Timetable Sheet Page](screenshots/timetable_sheet_page.png)

### The Workspace Dashboard
Track your focus quality and identify patterns of inconsistency over time:
Once onboarded, your primary cockpit coordinates daily progress, reflections, and targets:

![Dashboard Page](screenshots/dashboard_page.png)


---

## Core Features

WorkSpace is built around three core pillars that answer critical questions about your study habits:

### 1. Consistency Heatmap
*User Question:* **"Have I been showing up consistently?"**
*How it works:* Traditional calendars track presence; WorkSpace tracks *focused effort*. The consistency heatmap maps daily study sessions using a desaturated, monochrome scale. It highlights gaps and displays active streaks, making it impossible to hide three-day blocks of zero-effort study behind previous high-performance days.

### 2. Focus Monitoring
*User Question:* **"Is WorkSpace monitoring my study session?"**
*How it works:* During study sessions, WorkSpace locks the interface and monitors your engagement. It tracks pauses, window deflections, and idle periods, reporting a real-time Focus Score. If you step away or open a non-academic resource, the system logs the distraction, prompting an immediate accountability check when you return.

### 3. Study Capacity Growth
*User Question:* **"Am I improving over time?"**
*How it works:* Discipline is a muscle. WorkSpace calibrates your baseline target hours based on your onboarding profile and gradually escalates targets as you maintain consistency. Over weeks and months, the Study Capacity graph overlays your actual study hours against your baseline targets, showing you exactly how much your cognitive stamina has expanded.

---

## Technology Stack

WorkSpace is built to run natively on the desktop, leveraging a lightweight and modern technology stack:
*   **Frontend**: Vanilla HTML5, CSS3 (using custom design system tokens), and ES Modules (pure client-side Javascript, framework-free for maximum responsiveness).
*   **Backend Interface**: Python-driven micro-services (mocked locally for initial release).
*   **Desktop Shell**: Planned native Electron integration for system-level overlays, notifications, and keyboard hooks.

---

## Architecture Overview

WorkSpace adheres to a strict **Feature-Based Module Architecture**. Rather than separating code by technological layer (HTML/CSS/JS), the application is organized into self-contained feature folders:
```
client/
├── app/                 ← Application bootstrap, environment configurations, feature flags
├── shared/              ← Global design tokens, common styles, reusable UI components
└── modules/             ← Encapsulated features (authentication, onboarding, dashboard, etc.)
```
This ensures zero namespace collisions, clean ownership boundaries for developers, and makes frontend features fully mockable and testable in isolation.

For detailed technical specs and diagrams, see the [Architecture Overview](docs/architecture/Overview.md).

---

## Quick Start

Get your local development workspace running in less than a minute:

1.  **Clone the repository**:
    ```bash
    git clone https://github.com/your-username/workspace.git
    cd workspace
    ```

2.  **Start the local development server** (Python 3 required):
    ```bash
    cd client
    python -m http.server 3000
    ```

3.  **Open in your browser**:
    Navigate to `http://localhost:3000`.

*Note: In development mode, the **Developer Panel** (⚙ icon at the bottom-right) is active, enabling you to test auth states, bypass onboarding steps, toggle feature flags, and simulate backend latency or server errors.*

---

## Documentation

Comprehensive documentation is structured inside the [docs/](docs/) folder:

*   **[Product Documentation](docs/product/)**: Read the [Product Requirements Document (PRD)](docs/product/PRD.md) and check the [Roadmap](docs/product/Roadmap.md) for milestones.
*   **[Technical Architecture](docs/architecture/)**: Explore the [Architecture Overview](docs/architecture/Overview.md), check the [Design System Guidelines](docs/architecture/DesignSystem.md), and review [API Contracts](docs/architecture/ApiContracts.md).
*   **[Development & Contributing](docs/development/)**: Read the [Contributing Guide](docs/development/Contributing.md), understand our [Coding Guidelines](docs/development/CodingGuidelines.md), and follow our [Git Workflow](docs/development/GitWorkflow.md).

---

## Roadmap

### Current Version (v0.2.0)
*   **Immersive Hero Landing**: 3D scroll-driven head rotation, floating lightbulb hover effect, desaturated brand styling.
*   **Baseline Calibration**: Complete 4-step onboarding flow with draft persistence.
*   **Developer Panel**: Local environment override, mock server latency simulations, live state inspections.

### Future Vision (v1.0.0 and beyond)
*   **Session Engine**: Focused full-screen lock and post-session reflection journal.
*   **Analytics Hub**: Real-time study heatmaps and subject distribution graphs.
*   **Electron Wrapper**: System idle detection and offline-first data synchronization.

---

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
