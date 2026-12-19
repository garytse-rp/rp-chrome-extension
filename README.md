# RP Amplitude Experiments

Chrome toolbar extension for ResortPass testers. Experiment controls require an authorized Amplitude Experiment Management API key with access to the project and tester lists. The two page switches work without a key. No credentials are bundled.

<p align="center">
  <img src="docs/search-and-toggle.gif" width="438" alt="Searching for dynamic and switching the sample SRP Dynamic Grid experiment from control to treatment">
</p>

<details>
<summary>View the full menu screenshot</summary>

<p align="center">
  <img src="docs/extension-menu.png" width="438" alt="Amplitude Experiments menu showing sample staging overrides, treatment switches, and a variant dropdown">
</p>

</details>

## Install

Extract the ZIP to a folder you will keep, or clone this repository. Open `chrome://extensions` and turn on **Developer mode**.

1. Click **Load unpacked** and select the folder containing `manifest.json`.
2. Make sure the switch on the **RP Amplitude Experiments** card is on.

<p align="center">
  <img src="docs/chrome-install.png" width="779" alt="Chrome Extensions page with 1 marking Load unpacked and 2 marking the enabled switch on the RP Amplitude Experiments card">
</p>

Open a ResortPass page, pin the extension and click its icon.

### Connect to Amplitude

1. [Find your Management API key in Amplitude](https://app.amplitude.com/experiment/resortpass/management-api).
2. Enter the key in the extension, choose your project's US or EU region and select **Connect**. To replace or forget the key, right-click the extension icon and select **Options**.

## Page switches

Both switches start off. The first time you enable one, Chrome asks for site access. Each setting applies to the current ResortPass tab and future page loads in this Chrome profile.

- **Block popups** hides known marketing lightboxes, signup forms and their backdrops, including late-loading campaigns. It also looks for centered promotional dialogs. It leaves regular sign-in, checkout and cookie controls alone. Turn it off when testing a promotional campaign.
- **Auto-accept cookies** hides the ResortPass cookie banner before it appears and selects **I agree**. This allows analytics and marketing where permitted by the site. ResortPass honors Global Privacy Control and may save the choice to a signed-in account. If the choice fails to save or the banner is unrecognized, the extension restores the banner. Turning the switch off stops future clicks. To change an existing choice, use **Your privacy choices** on ResortPass.

## Experiments

The popup detects Staging on local and staging pages and Production on resortpass.com and www.resortpass.com. If your key lacks the matching web deployment, the popup reports it as unavailable. Check the deployment and ID before making changes. The Device ID and User ID buttons choose which ID to add to tester lists. When signed out, the popup uses the available device ID. To switch to User ID, click **User ID**, follow **Log in to ResortPass** and reopen the extension on the original page. Evaluation uses the page identity, including both IDs when available.

- **Override** shows your saved choices for running experiments in the current environment. Edit → Remove clears the tester override for the selected identity and removes the saved entry.
- **Active** shows evaluated assignments other than control and off, including saved experiments. It can overlap with Override.
- **All** lists running experiments. Search across them by name or key. A binary switch pins treatment or control when available. Multi-variant menus let you choose a variant or return to Default.

Changes update real Amplitude tester lists. Keep the popup open while saving. The extension checks Amplitude for a stable assignment, then verifies the server-rendered experiment data after reloading the tab. If the page still reports an old assignment, it retries the reload once without repeating the tester change. If the page cannot be verified, it stops. If confirmation times out, **Check again** retries evaluation without repeating the write.

## Data and permissions

Chrome local extension storage holds the Management API key, settings and saved experiment choices in this profile. It is not encrypted by the extension. Forgetting a key does not undo tester assignments. Use only on a trusted profile and never commit or distribute a configured key.

The popup uses activeTab and scripting to read Amplitude identifiers from the current ResortPass or local development page. It sends identifiers to Amplitude for evaluation and tester changes. The extension has access to Amplitude management and evaluation endpoints. Optional site access covers HTTPS pages on resortpass.com and resortpass.net, including subdomains, and HTTP on localhost and 127.0.0.1. The page scripts limit local behavior to ports 8000–8009.

No build step is required. Run the offline tests with `node --test tests/*.cjs`.
