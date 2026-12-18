<div align="center">

<img src="build/icon.png" width="92" height="92" alt="">

<h1>InterviewMate</h1>

[简体中文](README.md) · **English**

Practice interviews on Windows, macOS, and Linux. Follow the transcript as you speak and review each question afterward.

[![GitHub Actions CI](https://github.com/zhaoyubobobo1988/InterviewMate/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/zhaoyubobobo1988/InterviewMate/actions/workflows/ci.yml) [![Latest release](https://img.shields.io/github/v/release/zhaoyubobobo1988/InterviewMate?label=release&color=316e69)](https://github.com/zhaoyubobobo1988/InterviewMate/releases/latest) [![MIT license](https://img.shields.io/github/license/zhaoyubobobo1988/InterviewMate?color=a06422)](LICENSE)

[Downloads](#downloads) · [Connect to a server](#connect-to-a-server) · [Local demo](#local-demo) · [Build and test](#build-and-test) · [Deploy the server](https://github.com/zhaoyubobobo1988/InterviewMate-Server/blob/main/README.en.md)

</div>

## Downloads

| Platform | Processor | Download v1.0.3 | Installation |
| --- | --- | --- | --- |
| Windows | x64 | **[Windows installer · EXE](https://github.com/zhaoyubobobo1988/InterviewMate/releases/download/v1.0.3/InterviewMate-1.0.3-x64-setup.exe)** | Run the installer. |
| macOS | Apple silicon | **[Apple silicon · DMG](https://github.com/zhaoyubobobo1988/InterviewMate/releases/download/v1.0.3/InterviewMate-1.0.3-mac-arm64.dmg)** | Open the disk image and drag InterviewMate to Applications. |
| macOS | Intel | **[Intel · DMG](https://github.com/zhaoyubobobo1988/InterviewMate/releases/download/v1.0.3/InterviewMate-1.0.3-mac-x64.dmg)** | Open the disk image and drag InterviewMate to Applications. |
| Ubuntu / Debian | x64 | **[Debian package · DEB](https://github.com/zhaoyubobobo1988/InterviewMate/releases/download/v1.0.3/interviewmate_1.0.3_amd64.deb)** | Open the package in your system's software installer. |
| Linux | x64 | **[Portable · AppImage](https://github.com/zhaoyubobobo1988/InterviewMate/releases/download/v1.0.3/InterviewMate-1.0.3-linux-x86_64.AppImage)** | Make the file executable and run it. |

> [!IMPORTANT]
> **On first launch, the app creates a blank connection file and exits.** [Set your server's HTTPS endpoint](#connect-to-a-server), then reopen the app. To try InterviewMate without a server or model credentials, run the [local demo](#local-demo) from source.

<details>
<summary>Choose a Mac build, run the AppImage, or verify a download</summary>

On macOS, open the Apple menu and select **About This Mac**. Choose the Apple silicon build for an M-series chip or the Intel build for an Intel processor.

On Linux, choose either package. To run the AppImage, open a terminal in the download directory and run the following commands.

```sh
chmod +x InterviewMate-1.0.3-linux-x86_64.AppImage
./InterviewMate-1.0.3-linux-x86_64.AppImage
```

The Windows installer has no publisher signature. The Mac apps use ad hoc signatures and have not been signed with an Apple Developer ID or notarized. Your operating system may block the app. Compare your download with the [SHA-256 checksums in the v1.0.3 release notes](https://github.com/zhaoyubobobo1988/InterviewMate/releases/tag/v1.0.3) before installing.

</details>

## Interview workspace

![InterviewMate showing a list of transcribed questions on the left and a step-by-step answer to the selected question on the right](docs/workspace.png)

*The screenshot shows the Chinese interface with a demo account and simulated questions and answers. Select 查看回答 (View answer) beside a question to jump to its answer.*

- **Record and transcribe.** Capture your microphone or system audio. The app splits speech at pauses. For longer questions, select 长音频处理 (Long audio) to control when to submit the segment.
- **Practice answering.** Submit each transcript automatically or pick a question yourself. Add specialized terms to improve recognition, choose an answer style, and follow the response as it streams in.
- **Use your own materials.** If your server supports personal knowledge bases, upload PDF, DOCX, or Markdown files. The previous index stays available until the whole batch succeeds. See the [knowledge base guide in Chinese](docs/campus-knowledge-prd.md).
- **Review a session.** Browse past sessions on your device and export questions, answers, and recordings. The [user guide in Chinese](docs/usage.md) covers capture controls and other settings.

## Connect to a server

1. Ask your administrator for the HTTPS endpoint or follow the [English server setup guide](https://github.com/zhaoyubobobo1988/InterviewMate-Server/blob/main/README.en.md#desktop-setup) to deploy account and interview services.
2. Launch the app once. Open `campus-connection.json` at the location shown in the prompt. Replace the example domain below with your own and save the file as UTF-8 JSON.
3. Reopen InterviewMate and sign in. New accounts start with zero minutes. An administrator must allocate interview time before you can start a session.

```json
{
  "baseUrl": "https://interview.example.org/v1"
}
```

| Installation | Connection file |
| --- | --- |
| Windows | `%APPDATA%\InterviewMate\campus-connection.json` |
| macOS | `~/Library/Application Support/InterviewMate/campus-connection.json` |
| Linux | `~/.config/InterviewMate/campus-connection.json` by default. If `XDG_CONFIG_HOME` is set, use `$XDG_CONFIG_HOME/InterviewMate/campus-connection.json`. |
| From source | Copy [campus-connection.example.json](campus-connection.example.json) to `campus-connection.json` in the repository root. |

**If the app rejects the file**, check for a hidden `.txt` extension and use double quotes in JSON. The URL must use HTTPS and end in `/v1`. Omit the trailing slash, credentials, query string, and fragment.

Upgrading from v1.0.2 also requires this file. To switch servers, sign out, edit the file, and restart the app. The app ships without a server address and ignores addresses and keys from older settings. The interface has no address field, and the renderer cannot request the saved address through the configuration API.

## Local demo

Install Git, Node.js 24, npm, and OpenSSL 3. On Windows, you can use the OpenSSL bundled with Git for Windows. If PowerShell blocks npm scripts, use `npm.cmd` in place of `npm`.

```sh
git clone https://github.com/zhaoyubobobo1988/InterviewMate.git
cd InterviewMate
npm ci
npm run runtime:install
npm run demo:https
```

Sign in with the temporary credentials printed in the terminal. The local HTTPS service simulates transcription and answers. It leaves your connection file untouched. The full knowledge base requires a configured server.

To use your own server from source, [create the connection file](#connect-to-a-server) and run `npm start` from the repository root.

## Build and test

After installing the dependencies above, run the syntax checks, automated tests, and local HTTPS integration test.

```sh
npm run check
npm test
npm run demo:https -- --check
```

Build on the target operating system. The packages go into `dist/`. You can build them without a personal connection file.

| Target | Command | Output |
| --- | --- | --- |
| Windows x64 | `npm run dist:win` | NSIS installer |
| macOS arm64 / x64 | `npm run dist:mac` | One DMG per architecture |
| Linux x64 | `npm run dist:linux` | DEB and AppImage |

[GitHub Actions](.github/workflows/ci.yml) runs tests on Windows, Linux, and both Mac architectures, and scans for sensitive information. On pushes to `main` and manual runs, each Mac runner also downloads its native DMG from the latest release, verifies it, mounts it, launches the app, and tests sign-in with an external connection file.

## Data and privacy

Get consent before recording or processing other people's material. System audio may include sound from other apps. Once connected, InterviewMate sends audio, questions, and uploaded documents to your configured server. Protect the session history and files you export.

Keep the connection file on your device. Database, MinIO, Redis, and model service addresses and credentials belong on the server.

## License

The project's original code is available under the [MIT License](LICENSE). The Aubrey typeface uses the [SIL Open Font License](src/ui/fonts/Aubrey-OFL.txt). Other third-party dependencies and assets retain their own licenses.
