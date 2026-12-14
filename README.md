# Radhouse for iOS and Android

Talk to your own [Radhouse](https://github.com/Running-Digitally/radhouse)
agent from your phone. Enter the address of a workspace you already use and
pick up the conversation there. You can switch servers without building a
different app.

If you just want to look around, choose **Explore the app preview**.
It opens a sample conversation without connecting to a server.

## Connect to your agent

1. Finish setup in the web workspace. Use the **same trusted HTTPS address**
   your phone can reach over Wi-Fi, a VPN or the Internet. The server must
   allow that exact origin for sign-in and issue a Secure session cookie.
   On a phone, `localhost` points to the phone itself.
2. Enter a DNS name or IPv4 address, for example `https://home.example.com`
   or `home.example.com:8443`. HTTPS is implicit. Leave off any path, query,
   fragment or login details. Use the final address since checks reject
   redirects. The phone must trust the certificate.
3. Choose **Verify server** for a direct installation. If protected by
   **Cloudflare Access**, enable that option and enter the team domain
   (`team.cloudflareaccess.com`) and 64-character hexadecimal application
   audience tag from your administrator. Continue through Access in the
   system browser, then return to the app.
4. Check the address on **Sign in to Radhouse** before entering your Radhouse
   username, password and six-digit authenticator code if required. Choose
   **Open my workspace**. Later launches check the saved session and return
   to the server's conversation. **Explore the app preview** uses sample data.

Server checks establish API compatibility. A site can imitate those responses.
Only enter an address you trust. The app saves one verified address and Access
configuration in secure storage. It saves the session separately and never
persists the password or authenticator code.

- **Settings → Sign-in and skills** offers Face ID, Touch ID or Android
  biometrics on supported phones with an enrolled biometric and an updated
  server. Turn this on to protect the saved session on launch and after ten
  minutes away. An expired or revoked session requires signing in again.
  Password sign-in is still available if your device can’t unlock.
- **Sign out** keeps the saved address and clears biometric unlock.
- **Change server** signs out and discards unsent drafts after confirmation.
  The previous address stays saved until its replacement passes verification.
- **Remove saved server** clears the connection on this phone. Server data
  and the system browser's own single sign-on session are unaffected.

Use Settings while connected. Change and removal are also available from
sign-in and recovery. If sign-out cannot reach the server, a remote session
may remain active until revoked or expired.

## What your workspace provides

- **Chat** uses the conversation and model choices from the connected
  workspace. On servers with reply streaming enabled, keep Chat open to
  see your agent's progress and read the reply as it arrives. If the
  connection drops, Chat checks for the saved reply automatically. You
  can leave Chat without stopping the agent.
- **Skills** appear beside the model picker when your workspace permits
  skill creation. Ask for a reusable skill and choose **Review skill** on
  the finished answer, or open **Skills → New skill** to write one.
  Review the instructions and choose **Save skill**. On current servers,
  an active owner can save after review by default. To add a check, open
  **Settings → Sign-in and skills → Require verification after 10 minutes**.
  This setting applies on web and mobile. A confirming phone signs a one-time
  challenge with a key protected alongside its session. The signature is valid
  only for skill confirmation. Older servers can still request password and
  code confirmation. Wait for **Skill saved** before using it. Skills are
  single Markdown documents up to 24 KB, shared with the web workspace.
  Choose **Use in chat** or pick a saved skill from **Skills**. Add your
  task and press **Send message**. The app sends the same `/skill name`
  command as web Chat. You can remove it without losing your draft.
  Instructions go to the selected model and grant no extra tools.
- **Local models** appear when your Radhouse server supports them and you
  have connected a provider in the web workspace. In Chat, open the model
  control above the message field and choose **Refresh models**. Inference
  runs through your server. No model weights are installed on the phone.
- **Browser and Terminal** depend on the features enabled on the server.
  Choose **Terminal → Open terminal** to start a shell on your agent’s
  virtual machine. Use **Share with chat** to review selected text or
  recent output before adding it to a draft.
  [See terminal controls and session behavior](docs/terminal.md).
- **Reply notifications** require separate client and server setup and your
  consent. You can use Chat without configuring notifications.

## Run from source

Install Node.js 22.11 or newer and the
[React Native development tools](https://reactnative.dev/docs/set-up-your-environment)
for your platform. Run these commands from the root of this repository.

```sh
npm ci
npm run quality
```

The quality check runs TypeScript, ESLint and the Jest suite with synthetic
fixtures. It needs no server, account or signing credentials.

### iOS

On macOS, install Xcode, a simulator runtime and CocoaPods.

```sh
(cd ios && pod install)
npm run ios
```

Open `ios/RadhouseMobile.xcworkspace` for Xcode development. Use
`npm run ios:build` to compile a Release simulator build.

### Android

Install JDK 17, Android SDK 36 and the NDK version specified in
[`android/build.gradle`](android/build.gradle). Set `ANDROID_HOME` to the
SDK location. Start an emulator or attach a development device.

```sh
npm run android
```

To compile a debug APK without launching a device, run
`(cd android && ./gradlew :app:assembleDebug)`.

### Building for your own distribution

Choose your own application identifiers, signing credentials and entitlements.
For optional Firebase messaging, supply your own matching
`ios/RadhouseMobile/GoogleService-Info.plist` or
`android/app/google-services.json` locally. Both files are ignored.
Keep signing keys and provider credentials outside the repository.

## Project notes

- [Server requirements and connection lifecycle](docs/connection.md)
- [Terminal design and evaluation](docs/terminal.md)
- [Reporting a security issue](SECURITY.md)
- [Third-party notices](THIRD_PARTY_NOTICES.md)

## License

Radhouse for iOS and Android is licensed under the [Apache License 2.0](LICENSE).
See [third-party notices](THIRD_PARTY_NOTICES.md) for included components.
