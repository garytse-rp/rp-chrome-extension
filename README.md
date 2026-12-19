# RP Amplitude Experiments

Chrome toolbar extension for ResortPass testers. Requires an authorized Amplitude Experiment Management API key with access to the project and tester lists. No credentials are bundled.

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

1. Extract the ZIP to a folder you will keep, or clone this repository.
2. Open `chrome://extensions`, enable Developer mode, choose **Load unpacked** and select the folder containing `manifest.json`.
3. Open a ResortPass page, pin the extension and click its icon.
4. [Find your Management API key in Amplitude](https://app.amplitude.com/experiment/resortpass/management-api).
5. Enter the key in the extension, choose your project's US or EU region and select **Connect**. To replace or forget the key, right-click the extension icon and select **Options**.

## Use

The popup detects Staging on local and staging pages and Production on resortpass.com and www.resortpass.com. If your key lacks the matching web deployment, the popup reports it as unavailable. Check the deployment and ID before making changes. The Device ID and User ID buttons choose which ID to add to tester lists. When signed out, the popup uses the available device ID. To switch to User ID, click **User ID**, follow **Log in to ResortPass** and reopen the extension on the original page. Evaluation uses the page identity, including both IDs when available.

- **Override** shows your saved choices for running experiments in the current environment. Edit → Remove clears the tester override for the selected identity and removes the saved entry.
- **Active** shows evaluated assignments other than control and off, including saved experiments. It can overlap with Override.
- **All** lists running experiments. Search across them by name or key. A binary switch pins treatment or control when available. Multi-variant menus let you choose a variant or return to Default.

Changes update real Amplitude tester lists. Keep the popup open while saving. The extension checks Amplitude for a stable assignment, then verifies the server-rendered experiment data after reloading the tab. If the page still reports an old assignment, it retries the reload once without repeating the tester change. If the page cannot be verified, it stops. If confirmation times out, **Check again** retries evaluation without repeating the write.

## Data and permissions

Chrome local extension storage holds the Management API key, settings and saved experiment choices in this profile. It is not encrypted by the extension. Forgetting a key does not undo tester assignments. Use only on a trusted profile and never commit or distribute a configured key.

The popup uses activeTab and scripting to read Amplitude identifiers from the current ResortPass or local development page. It sends identifiers to Amplitude for evaluation and tester changes. Host permissions cover Amplitude management and evaluation endpoints only.

No build step is required. Run the offline tests with `node --test tests/worker.test.cjs`.
