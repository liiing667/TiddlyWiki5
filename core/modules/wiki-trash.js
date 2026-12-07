/*\
title: $:/core/modules/wiki-trash.js
type: application/javascript
module-type: wikimethod

Trash ("recycle bin") methods for the wiki object. Deletions performed
through these methods keep the tiddler text and any associated resources so
that they can be restored until the trash is explicitly emptied.

\*/

"use strict";

/*
Get the trash manager for this wiki, creating it on demand
*/
exports.getTrash = function() {
	if(!this.trash) {
		this.trash = new $tw.Trash({wiki: this});
	}
	return this.trash;
};

/*
Move a batch of tiddlers into the trash instead of deleting them outright.
Returns {batch: batchId, entries: [entry], errors: [{title,error}]}
*/
exports.trashTiddlers = function(titles,options) {
	return this.getTrash().trashTiddlers(titles,options);
};

/*
Get the current trash entries
*/
exports.getTrashEntries = function() {
	return this.getTrash().getEntries();
};

/*
Get a single trash entry by id or title
*/
exports.getTrashEntry = function(id) {
	return this.getTrash().getEntry(id);
};

/*
Restore selected trash entries (by id or title)
*/
exports.restoreTrashEntries = function(ids) {
	return this.getTrash().restoreEntries(ids);
};

/*
Undo the most recent batch of deletions
*/
exports.undoTrash = function() {
	return this.getTrash().undo();
};

/*
Permanently purge selected trash entries (by id or title). Failed cleanups
stay in the trash and can be retried; read-only resources are preserved
*/
exports.purgeTrashEntries = function(ids,callback) {
	return this.getTrash().purgeEntries(ids,callback);
};

/*
Confirm the cleanup of the entire trash; purged tiddlers cannot be restored
*/
exports.emptyTrash = function(callback) {
	return this.getTrash().emptyTrash(callback);
};
