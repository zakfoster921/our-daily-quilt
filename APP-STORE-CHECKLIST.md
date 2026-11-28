# OUR DAILY QUILT App Store Checklist

## App Record

- App name: OUR DAILY QUILT
- Bundle ID: `com.zakfoster.ourdailyquilt`
- SKU: `our-daily-quilt-ios`
- Primary category: Lifestyle
- Content rights: The app includes quotes and artwork curated by the maker.
- Privacy Policy URL: `https://our-daily-quilt-production.up.railway.app/privacy.html`
- Support URL: `https://our-daily-quilt-production.up.railway.app/support.html`

## Releasing a new version

- `npm run ios` (and `npm run android:prep`) now handle the version number themselves. You do not need to run `ios:shipped` or `ios:bump-version` after a release goes live.
- iOS: the script asks the public App Store lookup what is live. If the app's version is not higher, it bumps the version automatically and records the live version as last shipped. The App Store can lag a few hours after a release.
- Android: Google Play has no public lookup, so the script uses the higher of `android/last-shipped-version.txt` and the live App Store version. It can bump Android one notch more than strictly needed, which only changes the version label.
- If the lookup cannot be reached, the scripts fall back to the `last-shipped-version.txt` files and print a warning.
- Build numbers still bump on every run of `npm run ios` / `npm run android:prep`. If a build was already uploaded and you only need to re-sync, use `npm run cap:sync` instead to avoid a second bump.
- Code: `scripts/ios-version.cjs` and `scripts/android-version.cjs` (`check` command).

### Android bundle (avoids "You cannot remove all production APKs and App Bundles")
- That Play error means the bundle you uploaded reuses a versionCode Play already has, or is a stale file. Both are now guarded.
- `npm run android:bundle` does everything: version + build bump, iCloud cleanup, sync, signed `gradlew bundleRelease`, then verifies the bundle and prints `version 4.1 (123)`. It asks for the keystore password (hidden, not saved) unless `ANDROID_STORE_PASSWORD` / `ANDROID_KEY_PASSWORD` are set. Upload the file it prints (`android/app/build/outputs/bundle/release/app-release.aab`). Play should show the same version.
- `npm run android:check-aab` re-checks the newest bundle (or `python3 scripts/check-aab.py path/to/file.aab`) and flags a stale bundle, an iCloud-numbered copy, or a versionCode at or below the last one built.
- `android/last-built-versioncode.txt` records the highest versionCode ever built. `bump-android-build.cjs` always goes past it, so a number can't be reused. Commit this file.
- Build numbers differ between stores (Apple and Google count separately). Only the version name (e.g. 4.1) needs to match.
- iCloud copies like `values 2.xml` inside `node_modules/**/android/build` break Gradle. Fix: `rm -rf node_modules/@capacitor/*/android/build node_modules/@capacitor/android/capacitor/build node_modules/@capacitor-firebase/*/android/build node_modules/@capawesome/*/android/build android/app/build`. Best long-term fix: keep the project out of iCloud Drive.

## Description Draft

OUR DAILY QUILT is a small daily ritual for making something beautiful together.

Each day, everyone receives the same quote. Choose a color that feels true, add it to the shared quilt, and watch the day become a collaborative piece of textile-inspired art. Tomorrow, a new quote appears and a new quilt begins.

You can revisit past quilts, submit quote suggestions for review, share the daily quilt, and turn on optional notifications.

## Review Notes Draft

OUR DAILY QUILT does not require an account or login. The app creates an anonymous device identifier so a user can add one color to the daily quilt and keep local color history.

Quote submissions are optional and are reviewed before they appear in the app. Push notifications are optional and used for daily quote reminders. Hidden admin access and test console commands are disabled in the release configuration.

Core review flow:
1. Open the app.
2. Read the daily quote.
3. Choose a color and add it to the quilt.
4. Visit the About screen for Privacy Policy and Support links.
5. Optionally test quote submission, archive browsing, and sharing.

## App Privacy Answers

Likely data collected:
- User content: selected quilt colors and optional quote submissions.
- Identifiers: anonymous app-generated device ID and push notification token.
- Contact info: optional first name if the user enters one.
- Usage/diagnostics: technical logs handled by Firebase, Google Cloud, Railway, and Apple.

Likely data not collected:
- Location.
- Contacts.
- Health or fitness data.
- Financial information.
- Tracking across other companies' apps or websites.

## Screenshot Checklist

- First quote screen.
- Color picker / add-to-quilt flow.
- Completed daily quilt.
- Archive screen.
- About screen showing Privacy Policy and Support links.

## TestFlight QA Checklist

- First launch works on a clean install.
- Daily quote loads.
- Color selection and block submission work.
- Returning-user state works after force quit.
- Archive loads.
- Quote submission posts and shows success/failure clearly.
- Share/save flow works.
- Notification permission prompt is understandable.
- Privacy Policy and Support links open from the About screen.
- App still behaves acceptably with a weak or missing network connection.
