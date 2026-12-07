/*\
title: test-trash.js
type: application/javascript
tags: [[$:/tags/test-spec]]

Tests for the trash ("recycle bin"): $:/core/modules/trash.js and
$:/core/modules/wiki-trash.js. Deleted tiddlers must keep their text and
associated files so a batch of deletions can be undone; confirmed cleanups
are permanent; failed cleanups stay visible and retryable; read-only
resources are never removed as a side effect.

The file-backed specs are node-only; reproduce them from the CLI with
`npm test`, not the browser console.

\*/
"use strict";

describe("Trash (recycle bin)", function() {

	var fs = $tw.node ? require("fs") : null,
		path = $tw.node ? require("path") : null;

	var directory = $tw.node ? path.resolve("/tmp/tw5-test-trash") : null;

	function freshWiki() {
		var wiki = new $tw.Wiki();
		wiki.addTiddler({title: "Note A",text: "alpha body",tags: "one two"});
		wiki.addTiddler({title: "Note B",text: "beta body"});
		wiki.addTiddler({title: "Note C",text: "gamma body"});
		return wiki;
	}

	function freshTrash(wiki,files) {
		return new $tw.Trash({
			wiki: wiki,
			files: files || {},
			trashFolder: directory
		});
	}

	if($tw.node) {
		beforeEach(function() {
			fs.rmSync(directory,{recursive: true,force: true});
			fs.mkdirSync(directory,{recursive: true});
		});
		afterEach(function() {
			// Make sure blocked-cleanup specs cannot leave the directory undeletable
			require("child_process").execSync("chmod -R u+rwX " + directory,{stdio: "ignore"});
			fs.rmSync(directory,{recursive: true,force: true});
		});
	}

	it("keeps the full text of deleted tiddlers in the trash", function() {
		var wiki = freshWiki(),
			trash = freshTrash(wiki),
			result = trash.trashTiddlers(["Note A","Note B"]);
		expect(result.batch).toBe("batch-1");
		expect(result.entries.length).toBe(2);
		expect(result.errors.length).toBe(0);
		// The tiddlers are gone from the wiki
		expect(wiki.getTiddler("Note A")).toBe(undefined);
		expect(wiki.getTiddler("Note B")).toBe(undefined);
		expect(wiki.getTiddler("Note C")).not.toBe(undefined);
		// ...but their content survives in the trash
		var entries = trash.getEntries();
		expect(entries.length).toBe(2);
		expect(entries[0].title).toBe("Note A");
		expect(entries[0].fields.text).toBe("alpha body");
		expect(entries[0].fields.tags).toBe("one two");
		expect(entries[0].status).toBe("trashed");
		// ...and is visible through the $:/trash tiddler
		var persisted = JSON.parse(wiki.getTiddlerText("$:/trash"));
		expect(persisted.entries.length).toBe(2);
		expect(persisted.entries[1].fields.text).toBe("beta body");
	});

	it("undoes a whole batch of deletions", function() {
		var wiki = freshWiki(),
			trash = freshTrash(wiki);
		trash.trashTiddlers(["Note A","Note B"]);
		var restored = trash.undo();
		expect(restored.sort()).toEqual(["Note A","Note B"]);
		expect(wiki.getTiddlerText("Note A")).toBe("alpha body");
		expect(wiki.getTiddlerText("Note B")).toBe("beta body");
		expect(trash.getEntries().length).toBe(0);
	});

	it("restores selected entries by title or id", function() {
		var wiki = freshWiki(),
			trash = freshTrash(wiki),
			result = trash.trashTiddlers(["Note A","Note B"]),
			id = result.entries[1].id;
		expect(trash.restoreEntries(["Note A"])).toEqual(["Note A"]);
		expect(wiki.getTiddlerText("Note A")).toBe("alpha body");
		expect(trash.getEntries().length).toBe(1);
		expect(trash.restoreEntries([id])).toEqual(["Note B"]);
		expect(wiki.getTiddlerText("Note B")).toBe("beta body");
		expect(trash.getEntries().length).toBe(0);
	});

	it("cannot restore tiddlers once the cleanup is confirmed", function() {
		var wiki = freshWiki(),
			trash = freshTrash(wiki);
		trash.trashTiddlers(["Note A","Note B"]);
		var summary = trash.emptyTrash();
		expect(summary.purged.sort()).toEqual(["Note A","Note B"]);
		expect(summary.failed).toEqual([]);
		expect(trash.getEntries()).toEqual([]);
		// Nothing left to undo
		expect(trash.undo()).toEqual([]);
		expect(wiki.getTiddler("Note A")).toBe(undefined);
		expect(JSON.parse(wiki.getTiddlerText("$:/trash")).entries).toEqual([]);
	});

	it("never trashes the trash itself, missing tiddlers or the same title twice", function() {
		var wiki = freshWiki(),
			trash = freshTrash(wiki);
		trash.trashTiddlers(["Note A"]);
		var result = trash.trashTiddlers(["$:/trash","Missing","Note A"]);
		expect(result.batch).toBe(null);
		expect(result.entries).toEqual([]);
		expect(trash.getEntries().length).toBe(1);
	});

	it("persists the trash across manager instances", function() {
		var wiki = freshWiki(),
			trash = freshTrash(wiki);
		trash.trashTiddlers(["Note A"]);
		var reloaded = freshTrash(wiki);
		expect(reloaded.getEntries().length).toBe(1);
		expect(reloaded.getEntries()[0].fields.text).toBe("alpha body");
		expect(reloaded.undo()).toEqual(["Note A"]);
		expect(wiki.getTiddlerText("Note A")).toBe("alpha body");
	});

	it("exposes the trash through the wiki methods", function() {
		var wiki = freshWiki();
		wiki.trashTiddlers(["Note A","Note B"]);
		expect(wiki.getTrashEntries().length).toBe(2);
		expect(wiki.getTrashEntry("Note A").fields.text).toBe("alpha body");
		expect(wiki.undoTrash().sort()).toEqual(["Note A","Note B"]);
		expect(wiki.getTiddlerText("Note B")).toBe("beta body");
		wiki.trashTiddlers(["Note C"]);
		var summary;
		wiki.emptyTrash(function(err,s) {
			summary = s;
		});
		expect(summary.purged).toEqual(["Note C"]);
		expect(wiki.getTrashEntries()).toEqual([]);
	});

	if($tw.node) {

		function writeFile(relative,content) {
			var filepath = path.join(directory,relative);
			$tw.utils.createDirectory(path.dirname(filepath));
			fs.writeFileSync(filepath,content);
			return filepath;
		}

		function fileBackedTrash() {
			var wiki = freshWiki(),
				files = {},
				tidPath = writeFile("tiddlers/Note_A.tid","title: Note A\n\nalpha body"),
				metaPath = writeFile("tiddlers/Note_A.tid.meta","title: Note A\n");
			files["Note A"] = {filepath: tidPath,hasMetaFile: true,type: "application/x-tiddler"};
			return {wiki: wiki,files: files,trash: freshTrash(wiki,files),tidPath: tidPath,metaPath: metaPath};
		}

		it("moves associated files into the trash folder and back on restore", function() {
			var setup = fileBackedTrash(),
				trash = setup.trash;
			trash.trashTiddlers(["Note A"]);
			// The original files are gone from the tiddlers folder...
			expect(fs.existsSync(setup.tidPath)).toBe(false);
			expect(fs.existsSync(setup.metaPath)).toBe(false);
			expect(setup.files["Note A"]).toBe(undefined);
			// ...and kept inside the trash folder
			var entry = trash.getEntries()[0];
			expect(entry.files.length).toBe(2);
			expect(fs.existsSync(entry.files[0].to)).toBe(true);
			expect(fs.readFileSync(entry.files[0].to,"utf8")).toBe("title: Note A\n\nalpha body");
			// Restore brings the files and the file info back
			expect(trash.undo()).toEqual(["Note A"]);
			expect(fs.existsSync(setup.tidPath)).toBe(true);
			expect(fs.existsSync(setup.metaPath)).toBe(true);
			expect(fs.readFileSync(setup.tidPath,"utf8")).toBe("title: Note A\n\nalpha body");
			expect(setup.files["Note A"].filepath).toBe(setup.tidPath);
			expect(setup.wiki.getTiddlerText("Note A")).toBe("alpha body");
		});

		it("deletes trashed files when the cleanup is confirmed", function() {
			var setup = fileBackedTrash(),
				trash = setup.trash;
			trash.trashTiddlers(["Note A"]);
			var entry = trash.getEntries()[0],
				trashedCopy = entry.files[0].to;
			var summary = trash.emptyTrash();
			expect(summary.purged).toEqual(["Note A"]);
			expect(fs.existsSync(trashedCopy)).toBe(false);
			expect(fs.existsSync(setup.tidPath)).toBe(false);
			expect(trash.getEntries()).toEqual([]);
		});

		it("keeps a blocked cleanup visible and retryable", function() {
			var setup = fileBackedTrash(),
				trash = setup.trash;
			trash.trashTiddlers(["Note A"]);
			var entry = trash.getEntries()[0],
				trashedCopy = entry.files[0].to,
				entryDir = path.dirname(trashedCopy);
			// Block the cleanup by making the folder holding the trashed file read-only
			fs.chmodSync(entryDir,0o555);
			var summary = trash.emptyTrash();
			expect(summary.failed).toEqual(["Note A"]);
			expect(summary.purged).toEqual([]);
			// The entry is still there, marked as failed with the error recorded
			entry = trash.getEntry("Note A");
			expect(entry).not.toBe(undefined);
			expect(entry.status).toBe("failed");
			expect(entry.error).toBeTruthy();
			expect(fs.existsSync(trashedCopy)).toBe(true);
			// Unblock and retry: the cleanup now succeeds
			fs.chmodSync(entryDir,0o755);
			summary = trash.emptyTrash();
			expect(summary.purged).toEqual(["Note A"]);
			expect(fs.existsSync(trashedCopy)).toBe(false);
			expect(trash.getEntries()).toEqual([]);
		});

		it("preserves read-only resources instead of clearing them", function() {
			var setup = fileBackedTrash(),
				trash = setup.trash;
			trash.trashTiddlers(["Note A"]);
			var entry = trash.getEntries()[0],
				trashedCopy = entry.files[0].to;
			// Make the trashed resource read-only
			fs.chmodSync(trashedCopy,0o444);
			var summary = trash.emptyTrash();
			expect(summary.preserved).toEqual(["Note A"]);
			expect(summary.purged).toEqual([]);
			// The read-only resource survived and the entry stays visible
			expect(fs.existsSync(trashedCopy)).toBe(true);
			expect(trash.getEntry("Note A").readonly).toBe(true);
			// Once writable again the cleanup goes through
			fs.chmodSync(trashedCopy,0o644);
			summary = trash.emptyTrash();
			expect(summary.purged).toEqual(["Note A"]);
			expect(fs.existsSync(trashedCopy)).toBe(false);
		});

		it("leaves a tiddler in place when its files cannot be moved", function() {
			var setup = fileBackedTrash(),
				trash = setup.trash;
			// Block the move by making the trash folder read-only
			fs.chmodSync(directory,0o555);
			var result = trash.trashTiddlers(["Note A"]);
			expect(result.errors.length).toBe(1);
			expect(result.entries).toEqual([]);
			// Nothing was lost: the tiddler and its files are untouched
			expect(setup.wiki.getTiddlerText("Note A")).toBe("alpha body");
			expect(fs.existsSync(setup.tidPath)).toBe(true);
			expect(trash.getEntries()).toEqual([]);
			fs.chmodSync(directory,0o755);
		});

		it("reports errors from cleanupTiddlerFiles instead of pretending success", function(done) {
			var oldPath = writeFile("old.tid","title: Old\n\nold body"),
				newPath = writeFile("new.tid","title: New\n\nnew body");
			// Block the deletion of the old file
			fs.chmodSync(directory,0o555);
			$tw.utils.cleanupTiddlerFiles({
				adaptorInfo: {filepath: oldPath},
				bootInfo: {filepath: newPath},
				title: "Old"
			},function(err) {
				// The failure must be reported so the leftover file cannot
				// silently resurrect the tiddler on the next cold start
				expect(err).toBeTruthy();
				expect(fs.existsSync(oldPath)).toBe(true);
				fs.chmodSync(directory,0o755);
				$tw.utils.cleanupTiddlerFiles({
					adaptorInfo: {filepath: oldPath},
					bootInfo: {filepath: newPath},
					title: "Old"
				},function(err2,fileInfo) {
					expect(err2).toBe(null);
					expect(fileInfo.filepath).toBe(newPath);
					expect(fs.existsSync(oldPath)).toBe(false);
					done();
				});
			});
		});

	}

});
