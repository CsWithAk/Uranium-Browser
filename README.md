# Uranium Browser

<p align="center">
  <img src="Browser-Preview\Uranium_Browser_V.1.0.0.png" alt="Uranium Browser - Home Screen Preview" width="100%"/>
</p>

<p align="center">
  <strong>Uranium Browser Home Page</strong>
</p>


### Browse Freely. Stay in Your Comfort. Experience a Better Web.

**Uranium Browser** is a modern, privacy-focused desktop web browser built with Electron and Chromium. Designed to provide a clean browsing experience with multi-profile isolation, built-in ad and tracker protection, secure local password management, and practical productivity tools.

Uranium brings browsing, privacy, and personalization together in one desktop application — giving users more control over their everyday web experience.

<p align="center">
  <a href="https://github.com/CsWithAk/Uranium-Browser">
    <img src="https://img.shields.io/badge/Project-Uranium%20Browser-16C7B5?style=for-the-badge&logo=electron&logoColor=white" alt="Uranium Browser"/>
  </a>
  <img src="https://img.shields.io/badge/Version-1.0.0-blue?style=for-the-badge" alt="Version 1.0.0"/>
  <img src="https://img.shields.io/badge/Platform-Windows-0078D6?style=for-the-badge&logo=windows&logoColor=white" alt="Windows"/>
  <img src="https://img.shields.io/badge/License-MIT-green?style=for-the-badge" alt="MIT License"/>
</p>

---

## ✨ Why Uranium Browser?

The modern web should be fast, comfortable, and respectful of user privacy.

Uranium Browser is built around three core principles:

- **Privacy First:** Built-in ad and tracker request blocking, isolated browser profiles, and local password storage.
- **Personalization:** Customize browser profiles, search engines, homepage, and browsing preferences.
- **Productivity:** Manage tabs, bookmarks, downloads, browsing history, passwords, and extensions from one application.

Whether you're browsing for work, studying, or everyday activities, Uranium aims to provide a flexible desktop browsing environment.

## 🚀 Features

### 🌐 Modern Browsing Experience

- Multi-tab browsing with tab management.
- Pinned tabs for frequently used websites.
- Back, forward, reload, and navigation controls.
- Recently closed tab restoration.
- Customizable homepage and new-tab dashboard.
- Configurable page zoom.
- Context menus with useful browsing actions.
- Four search engine options:
  - Google
  - Microsoft Bing
  - DuckDuckGo
  - Brave Search

### 👥 Multiple Browser Profiles

Keep different browsing environments separate.

- Create and manage up to 12 browser profiles.
- Personalize profiles with names, avatars, profile pictures, and colors.
- Open profiles in separate browser windows.
- Independent cookies and website sessions.
- Separate bookmarks, history, downloads, settings, and password vaults.
- Switch between personal, work, study, and other browsing environments.

### 🛡️ Privacy & Security

Uranium includes built-in privacy controls designed to give users greater control over their browsing activity.

- Built-in ad and tracker request blocking.
- Enable or disable ad blocking through settings.
- View blocked-request statistics.
- Per-website permission management.
- Control camera, microphone, location, and notification permissions.
- Clear selected browsing data.
- Manage cookies, cache, history, downloads, and bookmarks.
- Export and import supported browser data.

**Privacy is a priority, not an afterthought.**

### 🔐 Secure Password Manager

Manage saved website credentials using a local password vault.

- Save website credentials.
- Encrypt passwords using Electron's `safeStorage`.
- Generate strong random passwords.
- Reveal and copy saved credentials.
- Confirm before automatically filling saved passwords.
- Delete stored credentials when no longer needed.

Password data is stored locally and is not synchronized to a remote password server.

### 🧩 Extension Support

Extend the browser's functionality with unpacked Chromium extensions.

- Load extensions from local folders.
- Enable and disable installed extensions.
- Remove extensions from individual profiles.
- Manage extension installations through the browser interface.

*Extension compatibility depends on the Electron/Chromium implementation. Full Chrome Web Store compatibility is not guaranteed.*

### ⚡ Productivity Tools

Uranium includes several additional tools for everyday browsing:

- Reading mode for simplified article viewing.
- View page source.
- Built-in developer tools.
- Save webpages as HTML or MHTML.
- Print webpages.
- Search selected text.
- Google Lens integration.
- QR code generation for webpages.
- Translation shortcuts.
- Google account integration.
- Quick access to Google applications.

---

## 🛠️ Technology Stack

Uranium Browser is developed using modern desktop application technologies.

| Technology | Purpose |
|---|---|
| Electron 39 | Desktop application framework |
| Chromium | Web rendering engine |
| Node.js | Application runtime |
| JavaScript | Application logic |
| HTML5 & CSS3 | Browser interface |
| Electron safeStorage | Local password encryption |
| Electron Sessions | Browser session management |
| Electron Builder | Application packaging |
| NSIS | Windows installer |

---

## 📂 Project Structure

```text
Uranium-Browser/
│
├── scripts/
│   └── verify-project.js
│
├── src/
│   ├── assets/
│   │   └── uranium-icon.ico
│   │
│   ├── main.js
│   ├── browser.js
│   ├── chrome-preload.js
│   ├── preload.js
│   ├── private.js
│   ├── private-preload.js
│   └── ...
│
├── .env.example
├── .gitignore
├── package.json
├── package-lock.json
└── README.md
```

### Architecture Overview

- **main.js:** Electron main process, browser windows, profiles, sessions, navigation, downloads, privacy controls, and application services.
- **browser.js:** Browser interface, tabs, settings, bookmarks, history, passwords, profiles, and extension management.
- **preload scripts:** Controlled communication between the application interface and Electron processes.
- **private.js:** Private browsing window functionality.
- **scripts/verify-project.js:** Project verification and smoke checks.

---

## 💻 Getting Started

### Prerequisites

Before installing Uranium Browser from source, make sure you have:

- Windows 10 or Windows 11 (64-bit recommended).
- Node.js (LTS recommended).
- npm.
- Git.

### 1. Clone the Repository

```bash
git clone https://github.com/CsWithAk/Uranium-Browser.git
```

### 2. Navigate to the Project

```bash
cd Uranium-Browser
```

### 3. Install Dependencies

```bash
npm install
```

### 4. Start and use Uranium Browser without installation

```bash
npm start
```

The Electron application should now launch.

---

## ⚙️ Development Commands

| Command | Description |
|---|---|
| `npm start` | Launch Uranium Browser |
| `npm run dev` | Start development mode |
| `npm run check` | Run syntax and project verification checks |
| `npm run test:smoke` | Execute project smoke verification |
| `npm run dist:win` | Build Windows installer |
| `npm run dist:portable` | Build portable Windows application |

### Build for Windows

Create an installable Windows application:

```bash
npm run dist:win
```

Create a portable Windows executable:

```bash
npm run dist:portable
```

Build artifacts are generated inside:

```text
release/
```

---

## 🔒 Security & Privacy Notes

Uranium is designed with security-conscious Electron development practices.

Some of the implemented protections include:

- Context isolation for browser windows.
- Sandboxed preload and auxiliary windows where configured.
- Node.js integration disabled for web content.
- Controlled IPC communication.
- HTTP and HTTPS navigation validation.
- Local credential encryption using Electron safeStorage.
- Profile-specific browsing sessions and website data.

**Important:** No browser can guarantee complete protection against tracking, malicious websites, or all security vulnerabilities. Uranium is an actively evolving project and should not be considered a substitute for a professionally audited browser security platform.

---

## 🗺️ Development Roadmap

Uranium Browser is continuously evolving. The following areas represent planned improvements and ongoing development priorities.

| Area | Planned improvements |
|---|---|
| Ad Blocking | EasyList and EasyPrivacy integration |
| Cosmetic Filtering | Hide unwanted page elements |
| Privacy Dashboard | More detailed blocking statistics |
| Site Controls | Improved per-site privacy controls |
| Extensions | Better compatibility and extension toolbar |
| Updates | Automatic update checking and signed releases |
| Stability | Crash recovery and session restoration improvements |
| Testing | Comprehensive Windows testing and installer validation |
| Performance | Browser startup and resource optimization |

*Roadmap items are development goals, not a claim that every feature is already available.*

---

## 🤝 Contributing

Contributions, suggestions, and bug reports are welcome!

If you want to contribute:

1. Fork the repository.
2. Create a new feature branch.
3. Implement your improvements.
4. Run project verification checks.
5. Submit a Pull Request with a clear explanation.

```bash
git checkout -b feature/your-feature-name
```

We welcome contributions related to:

- Browser performance.
- Privacy and security.
- User interface improvements.
- Extension compatibility.
- Bug fixes and testing.
- Documentation.

---

## 🐛 Bug Reports & Feature Requests

Found a bug or have an idea to improve Uranium Browser?

Please open an issue on GitHub:

**[Report a Bug / Request a Feature](https://github.com/CsWithAk/Uranium-Browser/issues)**

When reporting an issue, include:
- Operating system and version.
- Uranium Browser version.
- Steps to reproduce the issue.
- Expected and actual behavior.
- Screenshots or logs, if available.

---

## 📜 License

<!-- Uranium Browser is released under the **MIT License**.

See the [LICENSE](LICENSE) file for details. -->

---

## 👨‍💻 Developed By

**Amit Kumar**

Software Developer | Founder & Developer of StackAmit

Building practical software solutions with a focus on modern technologies, performance, privacy, and user experience.

- GitHub: [@CsWithAk](https://github.com/CsWithAk)
- Portfolio: [cswithak.netlify.app](https://cswithak.netlify.app)
- LinkedIn: [Connect with me](https://www.linkedin.com/in/cswithak/)

---

<p align="center">
  <strong>☢️ Uranium Browser</strong>
  <br/>
  Browse Freely. Stay in Your Comfort.
  <br/><br/>
  If you find this project interesting, consider giving it a ⭐ on GitHub!
</p>