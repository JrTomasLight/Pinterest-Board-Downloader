[Read in Russian](README.md)

# Pinterest Board Downloader

A browser extension for downloading **Pinterest boards and individual pins**, including
full-size images, videos, carousels, and story pins.

- Files are numbered **from oldest to newest**. The oldest pin on the board starts with `0001_…`.
  Sort the folder by name from Z to A to see pins in board order, newest first.
- Each board section gets its own subfolder.
- Open `gallery.html` in the `_gallery` subfolder to browse the board just as you would on Pinterest,
  complete with videos. You can search, sort, view pins full screen, and see pins removed from the board
  in a separate tab. The `Single pins` folder has its own gallery, too.
- When you download a board again, the extension downloads only new pins.
- To save an individual pin, click **Download** on the pin itself, paste a link, or use the right-click menu.

No setup is needed. The extension runs in your browser, so just sign in to the Pinterest account you want to use.
The extension stores your data only on your computer and sends it only to Pinterest.
The extension checks GitHub for updates every 12 hours without sending any of your data.

**Supported browsers** include Chrome, Edge, Yandex Browser, and Opera. The extension doesn’t work in Firefox or Safari.

**Interface languages** — Russian, English, Spanish, Portuguese, German, French, Ukrainian, Belarusian, Japanese,
Italian, Turkish, Polish, Traditional Chinese, Korean, Indonesian, and Arabic.
Click the globe button in the header to change the language.

## Installation

1. Download `pinterest-board-downloader-<version>.zip` from the
   [Releases](../../releases/latest) page.
2. Extract it to a permanent location, such as `Documents\pinterest-board-downloader`.
   > Don’t delete or move this folder after installation. Your browser loads the extension directly from it.
3. Open your browser’s extensions page by pasting the appropriate address into the address bar.

   | Browser | Address |
   |---|---|
   | Chrome, Opera | `chrome://extensions` |
   | Edge | `edge://extensions` |
   | Yandex Browser | `browser://extensions` |

4. Turn on **Developer mode**. The switch is in the upper right, or in the lower left in Edge.
5. Click **Load unpacked** and select the folder you extracted. It should contain `manifest.json`
   and the `icons` subfolder. The folder picker only shows subfolders, so look for `icons`.
6. Click the puzzle piece icon 🧩 next to the address bar and pin **Pinterest Board Downloader**
   to keep the red button in view.

Your browser may display a warning about extensions in developer mode.
This is normal for any extension loaded from a folder.

## How to use the extension

### Download a board

Open a board or a board section on pinterest.com, then use either option below.

- Click **⬇ Download board** next to **Share** in the board header.
- Click the red extension button, then **Download this board**.

![Download board button in the board header](docs/screenshots/board-header.webp)

### Download an individual pin

There are four ways to download a pin.

- **Use the Download button on the pin.** Hover over a pin in your feed, on a board, or on the pin’s own page.
  A red **⬇ Download** button appears in the lower left corner.
- **Right-click** a pin on any Pinterest page and select **Download this pin**.
  On the pin’s own page, the menu item is called **Download the pin on this page**.
- Open the pin, click the extension button, then click **Download this pin**.
- **Paste a link.** Click the extension button. In the field labeled **Pin or board link:** paste the link
  and click **Download**. You can use regular pin links, short `pin.it/…` links from the app,
  and board links.

The extension saves individual pins in the `Single pins` folder. Each file name contains the pin’s title and ID.

![Right-click menu on a pin page](docs/screenshots/pin-context-menu.webp)

### Choose a folder on first use

Clicking a download button opens the **Downloads** tab. The first time you download something,
you’ll need to choose where to save it.

1. Click **Choose folder**.
2. Create a new folder, such as `Pinterest`, and select it.
   If you want to save files in Downloads or on your Desktop, create a subfolder there.
   Your browser won’t let you select Downloads or Desktop directly.
3. Allow the extension to edit files in the folder. To keep the browser from asking again,
   select **Allow on every visit**.

Downloads start automatically from then on.
Keep the Downloads tab open until you see **Done** followed by the file count,
or **No new pins** if you already have all the files.
You can add more boards and pins to the queue while a download is in progress.
The Downloads tab shows the queue. The numbers tell you what’s up next, and you can drag rows to change the order.
Click **Remove** to take a pending download out of the queue, or **Cancel** to stop the current download.
If you cancel, the next download starts immediately and any files you’ve already downloaded stay in the folder.
If you switch folders during a download, the current board finishes downloading to the original folder.
Click **Download here** in another tab to transfer the queue to that tab once the current board finishes.
Choose a location with enough free space. Pins almost always download in their original quality,
so a board with a few thousand pins can take up more than a gigabyte.

![Downloads tab](docs/screenshots/downloads-tab.webp)

## Folder structure

```
<your folder>\
├─ <author> - <board>\
│  ├─ _pins\                     ← files for pins on the board
│  │  ├─ 0001_<pin ID>.jpg
│  │  ├─ 0002_<pin ID>.mp4
│  │  ├─ 0003_<pin ID>_01.jpg    ← carousel or story pin with multiple files
│  │  └─ 0003_<pin ID>_02.jpg
│  ├─ _gallery\
│  │  ├─ gallery.html            ← browse the board as you would on Pinterest
│  │  ├─ pins.json               ← list of pins with links
│  │  ├─ board.json              ← board link used by My boards
│  │  └─ readme.txt              ← what’s in this folder
│  ├─ _removed from board\       ← files for pins no longer on the board (see below)
│  │  └─ readme.txt
│  └─ 1 <section>\
│     ├─ _pins\…
│     ├─ _gallery\…
│     └─ _removed from board\…
├─ Single pins\
│  ├─ <pin title> - <pin ID>.mp4
│  └─ _gallery\gallery.html      ← all individual pins, most recent downloads first
├─ How to use 1 — what's in this folder.png
├─ How to use 2 — what the settings do.png
└─ How to use 3 — what happens when you update a board.png
```

The names of the three guides and the `_pins`, `_gallery`, `_removed from board`, and `Single pins` folders
follow the interface language. If you switch languages, the extension replaces the guides and automatically
renames each board’s folders the next time you update that board. It won’t download your pin files again.

## Downloading a board again

When you download the same board to the same folder again, the extension compares the folder with the board.

- Pins you already have **won’t be downloaded again** and keep their numbers. The extension only renames
  files for pins you’ve reordered on the board. If you move a pin to another section, its files move to that section’s folder.
- Only new pins are downloaded. They get the next available numbers.
- The extension keeps files for pins you’ve removed from the board, moving them to the `_removed from board` subfolder.
- The extension deletes only exact duplicates of pin files. It checks the contents of the files as well as their size.

If a file name is already in use in `_removed from board`, the extension adds ` (2)`, ` (3)`, and so on.
If Pinterest shows significantly fewer pins than expected or the extension can’t determine which files
belong to a pin, it downloads only new files. The numbering, gallery, and pin list stay as they are.

A pin that’s still on the board can end up in `_removed from board` for two reasons.

- The file is an extra copy. Before version 1.4.0, errors during board updates sometimes created duplicates.
  Look in `_pins` for a numbered file with the same pin ID.
- Pinterest didn’t show all the pins because you were signed out or a VPN interfered.
  Sign in and download the board again.

See `readme.txt` in that folder for details. The files also appear in the gallery’s **Removed from board** tab.
You can delete any you no longer need.

### Duplicate pin files outside the `_pins` folder

Some Pinterest pin IDs contain letters, numbers, underscores (`_`), and hyphens (`-`) instead of just digits.
One example is `0481_AYDd1SIdxfk64pQbI8hMLTU….jpg`. Versions before 1.7.0 didn’t recognize these files,
which caused two problems.

- Each board update downloaded the same pin again under a new number. Over time, the folder filled up
  with identical images under different numbers (`0481_…`, `0486_…`, `0492_…`).
- When you upgraded to 1.6.0, these files stayed in the main board folder instead of moving to `_pins`.

Starting with version 1.7.0, the extension recognizes these pins. Just update the board.
The extension automatically deletes exact duplicates and moves any copies that differ to `_removed from board`.
It leaves your own files in the board folder untouched. This version also fixes another cause of duplicates.
Pinterest sometimes returns the same pin twice, and the extension now skips the second occurrence.

The extension also skips individual pins you’ve already downloaded.

## Settings

Open the **Settings** tab on the Downloads page or click **Settings** in the extension popup.

- **Simultaneous downloads** — Choose how many files to download at once, from 1 to 6. The default is 6.
  Lower this setting if downloads often fail, you’re using a VPN, or you’re saving to an external drive.
- **Number files** — Use names like `0001_<pin ID>.jpg` to keep files in order, or turn numbering off
  for names like `<pin ID>.jpg`.
- **Numbering order** — With **Oldest first (default)**, the oldest pin gets `0001`.
  New pins get the next available numbers, so existing files keep theirs.
  Sort the folder by name in descending order to see pins in board order.
  With **Board order (newest first)**, the newest pin gets `0001`, so each new pin changes every other file’s number.
- **Leave gaps in numbering** — By default, removing a pin leaves its number unused (`0001`, `0003`…).
  Other files keep their numbers. Turn this off to keep numbers consecutive. Each time you remove a pin,
  the extension renumbers every file after it.
- **Special characters in names** — Windows doesn’t allow `? : " < > / \ | *` in folder names.
  You can replace them with similar characters (`What is love？`) or underscores (`_`).
- **Board sections** — Choose **Separate folders** to give each section its own folder, or **One folder**
  to keep all pins on the board together and number them in a single sequence.
- **Gallery** — Choose whether to create `_gallery\gallery.html` so you can browse the board as you would on Pinterest.
- **Videos in pins** — Choose **Download**, **Cover only**, or **Skip**. With **Cover only**, the extension
  skips videos that have no cover image. It keeps any videos you’ve already downloaded.
- **Save videos without an MP4 as .ts** — Some videos are available on Pinterest only in segments.
  Turn this on to combine them into a single `.ts` file that plays in VLC. Turn it off to save just the cover image.
- **Notifications** and **Theme** (**Use system theme**, **Light**, or **Dark**).
- **Interface language** — By default, the extension uses your browser’s language if available.
  To switch languages, click the button with the globe and flag at the top of the Downloads tab or the extension popup.
  The extension replaces the guides and renames each board’s folders the next time you update that board.

Changes take effect on the next board in the queue. You don’t need to download anything again.
The next time you update a board, the extension automatically renames and moves files to match your settings.

> [!WARNING]
> Renaming a large number of files can put a heavy load on your drive and CPU for several minutes.
> This can happen after you change file numbering, numbering order, gaps, board sections, or special characters.
> It can also happen the first time you update a board downloaded with an earlier version.
> This is especially noticeable on external and USB drives. Keep the drive connected until the board update finishes.

## Troubleshooting

| Problem | What to do |
|---|---|
| The extension found very few pins | Sign in to Pinterest and click the download button again. |
| A **Continue** button appeared in the Downloads tab | Your browser needs you to confirm folder access again. Click **Continue** once. |
| The download is stuck on one file | If the Pinterest server stops responding, the extension automatically retries the file up to three times, then lists it under **Failed downloads** and moves on. If you’d rather skip the wait, click **Cancel** to start the next download immediately. |
| Downloads have stalled and nothing is happening | Refresh the Downloads tab (F5). The download restarts and skips files you already have, so you only download what’s left. |
| The extension can’t find pins, downloads keep failing, or many files appear under **Failed downloads** | A VPN, proxy, or other app or extension that bypasses network restrictions may be interfering. Pinterest and its image server (`pinimg.com`) may respond slowly or return errors when you use these tools. Try turning them off or adding an exception for Pinterest, then download the board again. The extension skips files you already have. |
| Some files didn’t download | Look under **Failed downloads** in the Downloads tab. Download the board again and the extension will retry just those files. |
| The update fails even though I selected the correct extension folder | Your antivirus software may be blocking the browser from changing the extension files. Add the extension folder and, if necessary, the browser folder to your antivirus exclusions, or temporarily disable the antivirus during the update. You can also update the extension manually. |
| A video was saved as `.ts` instead of `.mp4` | Pinterest doesn’t offer an MP4 version of this video. VLC and most other media players can open `.ts` files. To save just the cover image for these videos, turn off **Save videos without an MP4 as .ts** in Settings. |
| **Download** is missing from pins, **Download board** is missing from the board header, or **Download this pin** is missing from the right-click menu | Refresh the Pinterest page (F5). Tabs that were open when you installed or updated the extension need a refresh to pick up the changes. To open the menu, right-click the pin image itself. |

## Updating the extension

The extension checks GitHub for updates automatically in version 1.3.0 and later. When a new version is available,
a green arrow appears on the extension icon and an **Update** button appears in the Downloads tab.

1. Click **Update**. The first time, your browser will ask you to select the folder where you extracted
   the extension and allow it to edit files there. Choose the folder that contains `manifest.json`
   and the `icons` subfolder. The folder picker only shows subfolders, so look for `icons`
   and select the folder that contains it.
2. The extension downloads the new version, replaces the files, and restarts automatically.
3. Refresh any open Pinterest tabs (F5).

If a write error occurs, the extension tries to restore the previous files and lets you know if it can’t.
To check for updates manually, click **Check for updates** at the bottom of the Downloads tab.

During the update, the extension saves the previous files in a `Backup …` subfolder inside the extension folder.
It deletes the backup folder after a successful installation. Keep the tab open until the update finishes.
If the extension couldn’t restore the files, update it manually.

Antivirus software can block the browser from changing the extension files, causing the update to fail.
If that happens, add the extension folder and, if necessary, the browser folder to your antivirus exclusions,
or briefly disable your antivirus during the update. You can also update the extension manually as described below.

**Manual updates** also work for versions before 1.3.0, which don’t support automatic updates.

1. Download the latest archive from the [Releases](../../releases/latest) page.
2. Replace the files in the extension folder with the new ones from the archive.
3. Open `chrome://extensions` or your browser’s equivalent and click the circular arrow ↻ on the extension’s card.
4. Refresh the Pinterest tab.
