# MEKALA MEATS

Single-page meat shop website built with HTML, CSS and JavaScript, hosted on GitHub Pages and connected to Firebase.

## Website categories
- Chicken
- Mutton
- Lamb
- Goat Meat

## Deploy on GitHub Pages
1. Create a GitHub repository named `mekala-meats`.
2. Upload `index.html`, the `firebase/` folder and this README to the repository root.
3. Open **Settings → Pages**.
4. Under **Build and deployment**, choose **Deploy from a branch**.
5. Select branch `main` and folder `/ (root)`, then Save.
6. Wait for GitHub Pages to publish the site.

Your site URL will be:
`https://YOUR-GITHUB-USERNAME.github.io/mekala-meats/`

## Connect Firebase
Open `index.html` and find `FIREBASE_CONFIG` near the bottom. Replace every placeholder with the web app configuration from Firebase Console → Project settings → Your apps.

Set `STORE_WHATSAPP` to your WhatsApp number with country code and digits only, e.g. `919876543210`.

In Firebase Console:
1. Create a Cloud Firestore database and publish `firebase/firestore.rules`.
2. Enable Authentication → Email/Password.
3. Create your admin user in Authentication.
4. In Firestore, create an `admins` collection document whose document ID is the exact UID of that admin user. Add a `role` string field with value `admin`.
5. Enable Firebase Storage and publish `firebase/storage.rules`.

## Add products
Once Firebase is configured, open the website and scroll to Admin dashboard. Sign in using the admin account and add products with a name, category, price per kg, image URL and description.

## Important production notes
- The customer order form writes orders to Firestore. WhatsApp opens after a successful order write if a valid store number is configured.
- The customer checkout currently trusts browser-submitted item prices. Before accepting real payments or significant traffic, move order validation and price calculation to a trusted backend (for example Cloud Functions), and add Firebase App Check and abuse protection.
- The website does not process online payments. It collects order requests for store confirmation.
- Add your own product photos, prices, delivery charges, business contact details, privacy policy and terms before launch.
- Verify applicable local food-business licensing, hygiene, labelling and delivery requirements before operating.
- Never publish service-account credentials or private keys in this repository. Firebase web app config is intended for client-side use; Firestore and Storage security rules must protect your data.
