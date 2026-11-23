# CopyMoveTo

Copy or move the Finder selection to saved folders on your Mac.

- **Add New Destination** opens the destination form. Choose a folder and enable it for Copy, Move, or both.
- **Add Finder Folders as Destinations** adds several selected folders in one batch. It skips files and saved paths and gives folders with the same name distinct labels.
- **Manage Destinations** lists all destinations, including ones disabled for both Copy and Move. Use the action panel to add, edit, pin, delete, import, or export.
- **Copy To…** and **Move To…** use the destinations enabled for each operation. The file-conflict preference offers Prompt, Overwrite, Skip, and Keep Both.

## Import and export

Choose **Import Destinations** in Manage Destinations and select a CSV or JSON file. The preview reports invalid entries, unavailable folders, and conflicts. Import skips duplicates by default. The separate replacement action requires confirmation. A row can replace only one unambiguous existing destination.

CSV requires a header row with `name` and `path` and accepts `id`, `keywords`, `copy`, `move`, and `pinned`. JSON uses an array of objects with the same fields and accepts a string array for `keywords`. Use absolute folder paths. By default, entries are enabled for Copy and Move and are unpinned.

Choose **Export Destinations to CSV** or **Export Destinations to JSON** from the action panel. Both export the entire destination list to Downloads, with a distinct file name on repeated exports. CopyMoveTo CSV exports include an encoding marker so formula-protected text can be recovered during import.

Parts of the destination import and export workflow are adapted from [Folder Routes](https://github.com/raycast/extensions/pull/30523). See [its license](LICENSE-FOLDER-ROUTES).
