/*\
title: $:/core/modules/trash.js
type: application/javascript
module-type: global

The trash ("recycle bin") keeps tiddlers that have been deleted through the
user facing delete actions so that deletions can be reviewed, undone and
confirmed.

* Deleting moves a snapshot of the tiddler (including its text) into the
  trash instead of discarding it, and any files belonging to the tiddler are
  moved into a trash folder next to the wiki's "tiddlers" folder so that
  they cannot reappear on the next cold start.
* Restoring puts the tiddler back with its original fields and moves any
  associated files back to their original location.
* Confirming the cleanup ("purge") deletes the trashed files and drops the
  entry, after which the tiddler cannot be brought back. If a file cannot be
  deleted the entry stays in the trash, marked as failed, so that it remains
  visible and can be retried. Read-only files are never removed as a side
  effect of the cleanup; they are preserved and the entry stays visible.

Trash entries are persisted in the $:/trash tiddler so that they survive
restarts of the wiki.

\*/

"use strict";

// Get a reference to the file system, if it is available
var fs = $tw.node ? require("fs") : null,
	path = $tw.node ? require("path") : null;

var TRASH_TIDDLER_TITLE = "$:/trash",
	TRASH_FOLDER_NAME = "trash";

/*
Create a trash manager. Options include:
wiki: the wiki to which deletions apply
boot: boot object (defaults to $tw.boot)
files: hashmap of fileInfo objects by title (defaults to $tw.boot.files)
trashFolder: folder used to hold trashed files (defaults to <wikiPath>/trash)
*/
function Trash(options) {
	options = options || {};
	this.wiki = options.wiki;
	this.boot = options.boot || $tw.boot;
	this.files = options.files || this.boot.files;
	this.trashFolder = options.trashFolder || (this.boot.wikiPath ? path.resolve(this.boot.wikiPath,TRASH_FOLDER_NAME) : null);
	this.entries = [];
	this.nextEntryId = 1;
	this.nextBatchId = 1;
	this.load();
}

Trash.prototype.titleTrashTiddler = TRASH_TIDDLER_TITLE;

/*
Load the persisted trash entries from the $:/trash tiddler
*/
Trash.prototype.load = function() {
	var self = this;
	this.entries = [];
	var text = this.wiki.getTiddlerText(TRASH_TIDDLER_TITLE,""),
		data = text ? $tw.utils.parseJSONSafe(text,null) : null;
	if(data && $tw.utils.isArray(data.entries)) {
		this.nextEntryId = data.nextEntryId || 1;
		this.nextBatchId = data.nextBatchId || 1;
		$tw.utils.each(data.entries,function(entry) {
			if(entry && entry.title && entry.fields) {
				self.entries.push(entry);
			}
		});
	}
};

/*
Persist the trash entries into the $:/trash tiddler
*/
Trash.prototype.save = function() {
	this.wiki.addTiddler(new $tw.Tiddler(
		this.wiki.getTiddler(TRASH_TIDDLER_TITLE),
		{
			title: TRASH_TIDDLER_TITLE,
			type: "application/json",
			text: JSON.stringify({
				nextEntryId: this.nextEntryId,
				nextBatchId: this.nextBatchId,
				entries: this.entries
			},null,$tw.config.preferences.jsonSpaces)
		},
		this.wiki.getModificationFields()
	));
};

/*
Return a copy of the current trash entries
*/
Trash.prototype.getEntries = function() {
	return this.entries.slice(0);
};

/*
Return a single trash entry by id or title
*/
Trash.prototype.getEntry = function(id) {
	for(var t=0; t<this.entries.length; t++) {
		if(this.entries[t].id === id || this.entries[t].title === id) {
			return this.entries[t];
		}
	}
	return undefined;
};

/*
Return true if the given title is currently in the trash
*/
Trash.prototype.isInTrash = function(title) {
	return !!this.getEntry(title);
};

/*
Select entries by an array of entry ids or titles; a missing selector selects everything
*/
Trash.prototype.selectEntries = function(ids) {
	if(ids === undefined || ids === null) {
		return this.entries.slice(0);
	}
	if(!$tw.utils.isArray(ids)) {
		ids = [ids];
	}
	return this.entries.filter(function(entry) {
		return ids.indexOf(entry.id) !== -1 || ids.indexOf(entry.title) !== -1;
	});
};

/*
Move a batch of tiddlers into the trash. Returns a result object:
	{batch: batchId, entries: [entry], errors: [{title,error}]}
Tiddlers whose files cannot be moved into the trash folder are left
untouched in the wiki and reported in the errors array, so nothing is lost.
*/
Trash.prototype.trashTiddlers = function(titles,options) {
	options = options || {};
	var self = this,
		result = {batch: null,entries: [],errors: []};
	if(!$tw.utils.isArray(titles)) {
		titles = [titles];
	}
	// Collect the tiddlers that can actually be trashed
	var queue = [];
	$tw.utils.each(titles,function(title) {
		if(!title || title === TRASH_TIDDLER_TITLE) {
			return; // The trash itself must never be trashed
		}
		if(!self.wiki.tiddlerExists(title)) {
			return; // Nothing to trash; pure shadow tiddlers are read-only resources
		}
		if(self.isInTrash(title)) {
			return; // Already in the trash
		}
		queue.push(title);
	});
	if(queue.length === 0) {
		return result;
	}
	var batchId = "batch-" + (this.nextBatchId++);
	result.batch = batchId;
	$tw.utils.each(queue,function(title) {
		var tiddler = self.wiki.getTiddler(title),
			entry = {
				id: "entry-" + (self.nextEntryId++),
				batch: batchId,
				title: title,
				fields: tiddler.getFieldStrings(),
				fileInfo: null,
				files: [],
				status: "trashed",
				error: null,
				readonly: false,
				deleted: $tw.utils.stringifyDate(new Date())
			};
		// Move any associated files into the trash folder
		var fileInfo = self.files[title];
		if(fileInfo && fileInfo.filepath) {
			var moved = self.moveFilesToTrash(entry,fileInfo);
			if(moved.error) {
				result.errors.push({title: title,error: moved.error});
				return; // Leave the tiddler in the wiki, nothing is lost
			}
			entry.fileInfo = fileInfo;
			entry.files = moved.files;
			delete self.files[title];
		}
		self.entries.push(entry);
		self.wiki.deleteTiddler(title);
		result.entries.push(entry);
	});
	this.save();
	return result;
};

/*
Move the files belonging to a tiddler into the trash folder. Returns
{files: [{from,to}], error: null}; on failure any files moved so far are
moved back and the error message is returned.
*/
Trash.prototype.moveFilesToTrash = function(entry,fileInfo) {
	var result = {files: [],error: null};
	if(!fs || !this.trashFolder) {
		return result;
	}
	var sources = [fileInfo.filepath];
	if(fileInfo.hasMetaFile && fs.existsSync(fileInfo.filepath + ".meta")) {
		sources.push(fileInfo.filepath + ".meta");
	}
	var moved = [];
	for(var t=0; t<sources.length; t++) {
		var from = sources[t];
		if(!fs.existsSync(from)) {
			continue;
		}
		var to = path.join(this.trashFolder,entry.batch,entry.id,path.basename(from));
		try {
			$tw.utils.createDirectory(path.dirname(to));
			moveFile(from,to);
			moved.push({from: from,to: to});
		} catch(err) {
			// Roll back anything moved so far so that the tiddler is left intact
			$tw.utils.each(moved,function(file) {
				try {
					moveFile(file.to,file.from);
				} catch(e) {
					// Ignore rollback errors; the original error is reported
				}
			});
			result.error = err.message || String(err);
			return result;
		}
	}
	result.files = moved;
	return result;
};

/*
Restore the selected entries (by id or title), returning the restored titles
*/
Trash.prototype.restoreEntries = function(ids) {
	var self = this,
		restored = [];
	$tw.utils.each(this.selectEntries(ids),function(entry) {
		self.restoreEntry(entry);
		restored.push(entry.title);
	});
	if(restored.length > 0) {
		this.save();
	}
	return restored;
};

/*
Restore all the entries belonging to a deletion batch
*/
Trash.prototype.restoreBatch = function(batchId) {
	var self = this,
		restored = [];
	$tw.utils.each(this.entries.slice(0),function(entry) {
		if(entry.batch === batchId) {
			self.restoreEntry(entry);
			restored.push(entry.title);
		}
	});
	if(restored.length > 0) {
		this.save();
	}
	return restored;
};

/*
Undo the most recent batch of deletions, returning the restored titles
*/
Trash.prototype.undo = function() {
	if(this.entries.length === 0) {
		return [];
	}
	return this.restoreBatch(this.entries[this.entries.length - 1].batch);
};

/*
Restore a single entry: move the files back, restore the file info and
re-add the tiddler with its original fields
*/
Trash.prototype.restoreEntry = function(entry) {
	if(fs && this.trashFolder) {
		$tw.utils.each(entry.files,function(file) {
			if(fs.existsSync(file.to)) {
				try {
					$tw.utils.createDirectory(path.dirname(file.from));
					moveFile(file.to,file.from);
				} catch(err) {
					// The tiddler data is restored from the stored fields in
					// any case; the syncer regenerates the file on the next save
				}
			}
		});
		// Best effort removal of the now empty trash subfolders
		try {
			fs.rmdirSync(path.join(this.trashFolder,entry.batch,entry.id));
		} catch(e) {}
		try {
			fs.rmdirSync(path.join(this.trashFolder,entry.batch));
		} catch(e) {}
	}
	if(entry.fileInfo) {
		this.files[entry.title] = entry.fileInfo;
	}
	this.wiki.addTiddler(new $tw.Tiddler(entry.fields));
	removeFromArray(this.entries,entry);
};

/*
Permanently delete the selected entries (by id or title; missing selector
purges everything). Files that cannot be deleted keep their entry in the
trash, marked as failed, so the cleanup can be retried. Read-only files are
preserved and keep their entry visible. Invokes the callback with
(null,{purged: [title], failed: [title], preserved: [title]}) and also
returns the summary.
*/
Trash.prototype.purgeEntries = function(ids,callback) {
	var self = this,
		summary = {purged: [],failed: [],preserved: []};
	$tw.utils.each(this.selectEntries(ids),function(entry) {
		var outcome = self.purgeEntry(entry);
		summary[outcome === "purged" ? "purged" : (outcome === "preserved" ? "preserved" : "failed")].push(entry.title);
	});
	this.save();
	if(callback) {
		callback(null,summary);
	}
	return summary;
};

/*
Confirm the cleanup of the entire trash
*/
Trash.prototype.emptyTrash = function(callback) {
	return this.purgeEntries(null,callback);
};

/*
Permanently delete the files of a single entry. Returns "purged", "failed"
or "preserved" (read-only resources are left untouched)
*/
Trash.prototype.purgeEntry = function(entry) {
	var self = this,
		sawError = false,
		sawPreserved = false;
	if(fs && this.trashFolder) {
		$tw.utils.each(entry.files,function(file) {
			if(!fs.existsSync(file.to)) {
				return;
			}
			if(!isWritableFile(file.to)) {
				// Read-only resources must never be removed as a side effect
				sawPreserved = true;
				return;
			}
			try {
				fs.unlinkSync(file.to);
			} catch(err) {
				sawError = true;
				entry.error = err.message || String(err);
			}
		});
		if(!sawError && !sawPreserved) {
			// Best effort removal of the now empty trash subfolders
			try {
				fs.rmdirSync(path.join(self.trashFolder,entry.batch,entry.id));
			} catch(e) {}
			try {
				fs.rmdirSync(path.join(self.trashFolder,entry.batch));
			} catch(e) {}
		}
	}
	if(sawError) {
		entry.status = "failed";
		return "failed";
	}
	if(sawPreserved) {
		entry.readonly = true;
		entry.error = null;
		entry.status = "trashed";
		return "preserved";
	}
	removeFromArray(this.entries,entry);
	return "purged";
};

/*
Move a file, falling back to copy-and-delete across devices
*/
function moveFile(from,to) {
	try {
		fs.renameSync(from,to);
	} catch(err) {
		if(err.code === "EXDEV") {
			fs.copyFileSync(from,to);
			fs.unlinkSync(from);
		} else {
			throw err;
		}
	}
}

/*
Check whether a file is writable by this process
*/
function isWritableFile(filepath) {
	try {
		fs.accessSync(filepath,fs.constants.W_OK);
		return true;
	} catch(err) {
		return false;
	}
}

function removeFromArray(array,item) {
	var index = array.indexOf(item);
	if(index !== -1) {
		array.splice(index,1);
	}
}

exports.Trash = Trash;
