/*\
title: $:/core/modules/wiki-bulkops.js
type: application/javascript
module-type: wikimethod

Bulk tiddler operations such as rename.

\*/

"use strict";

var relinkers = $tw.modules.getModulesByTypeAsHashmap("relinker");
/*
Normalise the various forms that a set of renames can be supplied in:

	[{from: "A", to: "B"}]
	[["A","B"]]
	{from: "B"}  (an object mapping old titles to new titles)
	a JSON string containing any of the above

Returns an array of {from:,to:} objects. Duplicates are preserved here and
reported as conflicts by the planning code.
*/
function normaliseRenames(renames) {
	var result = [];
	if(typeof renames === "string") {
		renames = $tw.utils.parseJSONSafe(renames,[]);
	}
	if($tw.utils.isArray(renames)) {
		$tw.utils.each(renames,function(rename) {
			if($tw.utils.isArray(rename)) {
				result.push({from: rename[0],to: rename[1]});
			} else if(rename && typeof rename === "object") {
				result.push({
					from: rename.from !== undefined ? rename.from : (rename.old !== undefined ? rename.old : rename.title),
					to: rename.to !== undefined ? rename.to : (rename.new !== undefined ? rename.new : rename["new-title"])
				});
			}
		});
	} else if(renames && typeof renames === "object") {
		$tw.utils.each(renames,function(to,from) {
			result.push({from: from,to: to});
		});
	}
	return result;
}

/*
Build a rename/relink plan without modifying the wiki.

The plan contains:
	renames: [{from:,to:}] - the tiddlers whose titles will change
	mapping: {} - old title -> new title
	conflicts: [{type:,from:,to:,message:}] - reasons the plan cannot be applied
	changes: [{title:,field:,value:,details:[]}] - replacement field values

Apart from `details`, the plan is plain JSON and can safely be stored in a
tiddler while it is being previewed.

Options:
	relinkOnly - don't rename titles, only update references (used by
		tm-relink-tiddler and wiki.relinkTiddler)
	dontRenameInTags / dontRenameInLists / dontRenameInFields - as before
	allowOverwrite - explicitly allow a target that already exists to be
		overwritten. Without this an existing target is an unresolved conflict.
*/
function planRenameTiddlers(renames,options) {
	options = options || {};
	renames = normaliseRenames(renames);
	var self = this,
		plan = {
			renames: [],
			mapping: Object.create(null),
			conflicts: [],
			changes: []
		},
		sources = Object.create(null),
		targets = Object.create(null),
		validMoves = [];
	// First normalise and validate the individual moves
	$tw.utils.each(renames,function(rename) {
		var from = $tw.utils.trim(rename.from || ""),
			to = $tw.utils.trim(rename.to || "");
		if(!from && !to) {
			return;
		}
		if(!from || !to) {
			plan.conflicts.push({
				type: "empty-title",
				from: from,
				to: to,
				message: "Source and target titles must both be non-empty"
			});
			return;
		}
		if(from === to) {
			// A no-op rename doesn't need to appear in the plan
			return;
		}
		if(sources[from]) {
			plan.conflicts.push({
				type: "duplicate-source",
				from: from,
				to: to,
				message: "Tiddler \"" + from + "\" has more than one target"
			});
			return;
		}
		if(targets[to]) {
			plan.conflicts.push({
				type: "duplicate-target",
				from: from,
				to: to,
				message: "More than one tiddler would be renamed to \"" + to + "\""
			});
			return;
		}
		sources[from] = true;
		targets[to] = true;
		validMoves.push({from: from,to: to});
	});
	// Now check the existence of sources and targets. Targets that are themselves
	// being renamed away are fine: that's how swaps and cycles work.
	$tw.utils.each(validMoves,function(move) {
		var fromExists = self.tiddlerExists(move.from) || self.isShadowTiddler(move.from);
		if(!options.relinkOnly && !self.tiddlerExists(move.from)) {
			plan.conflicts.push({
				type: "missing-source",
				from: move.from,
				to: move.to,
				message: "Tiddler \"" + move.from + "\" does not exist"
			});
			return;
		}
		if(!options.relinkOnly && !options.allowOverwrite &&
				!sources[move.to] && (self.tiddlerExists(move.to) || self.isShadowTiddler(move.to))) {
			plan.conflicts.push({
				type: "target-exists",
				from: move.from,
				to: move.to,
				message: "A tiddler called \"" + move.to + "\" already exists"
			});
			return;
		}
		plan.mapping[move.from] = move.to;
		if(!options.relinkOnly) {
			plan.renames.push({
				from: move.from,
				to: move.to,
				fromExists: fromExists,
				toExists: self.tiddlerExists(move.to),
				isSwap: !!(sources[move.to] && targets[move.from])
			});
		}
	});
	// Only compute relinking changes if there is something to map. The relinkers
	// return the modified field values without touching the wiki, which lets a
	// preview be cancelled without leaving any trace.
	if($tw.utils.count(plan.mapping) > 0) {
		var changesByKey = Object.create(null);
		$tw.utils.each(relinkers,function(relinker,name) {
			var changes = [];
			if(typeof relinker.plan === "function") {
				changes = relinker.plan(self,plan.mapping,options) || [];
			} else if(typeof relinker.relink === "function" && options.relinkOnly) {
				// Legacy relinkers can only mutate. Run them only when explicitly
				// applying a relink, never while building a preview.
				relinker.relink(self,Object.keys(plan.mapping)[0],plan.mapping[Object.keys(plan.mapping)[0]],options);
			}
			$tw.utils.each(changes,function(change) {
				var key = change.title + "\u0000" + change.field;
				changesByKey[key] = change;
			});
		});
		$tw.utils.each(changesByKey,function(change) {
			plan.changes.push(change);
		});
	}
	plan.ok = plan.conflicts.length === 0;
	plan.hasChanges = plan.renames.length > 0 || plan.changes.length > 0;
	return plan;
}

/*
Apply a plan built by planRenameTiddlers. If there are unresolved conflicts
nothing is changed at all. This is the important guarantee for previewing:
the original tiddlers are only touched after the whole group can be applied.
*/
function applyRenamePlan(plan,options) {
	options = options || {};
	if(!plan || !plan.ok) {
		return {
			ok: false,
			conflicts: plan ? plan.conflicts : [],
			renames: [],
			changes: []
		};
	}
	var self = this,
		changeMap = Object.create(null),
		renames = plan.renames || [],
		sourceTitles = Object.create(null),
		newTiddlers = [],
		updatedTiddlers = [];
	$tw.utils.each(plan.changes || [],function(change) {
		changeMap[change.title] = changeMap[change.title] || Object.create(null);
		changeMap[change.title][change.field] = change.value;
	});
	$tw.utils.each(renames,function(rename) {
		sourceTitles[rename.from] = true;
	});
	// Capture every source tiddler *before* deleting anything, so that swaps and
	// cycles cannot lose data along the way.
	$tw.utils.each(renames,function(rename) {
		var oldTiddler = self.getTiddler(rename.from);
		if(!oldTiddler) {
			return;
		}
		var fields = Object.create(null),
			changes = changeMap[rename.from] || Object.create(null);
		fields.title = rename.to;
		$tw.utils.each(changes,function(value,field) {
			fields[field] = value;
		});
		var newTiddler = new $tw.Tiddler(oldTiddler,fields,self.getModificationFields());
		newTiddler = $tw.hooks.invokeHook("th-renaming-tiddler",newTiddler,oldTiddler);
		newTiddlers.push({
			tiddler: newTiddler,
			oldTiddler: oldTiddler,
			wasRelinked: !!changeMap[rename.from]
		});
	});
	// Build replacements for tiddlers that keep their title
	$tw.utils.each(Object.keys(changeMap),function(title) {
		if(sourceTitles[title]) {
			return;
		}
		var tiddler = self.getTiddler(title);
		if(!tiddler) {
			return;
		}
		var fields = Object.create(null);
		$tw.utils.each(changeMap[title],function(value,field) {
			fields[field] = value;
		});
		var newTiddler = new $tw.Tiddler(tiddler,fields,self.getModificationFields());
		newTiddler = $tw.hooks.invokeHook("th-relinking-tiddler",newTiddler,tiddler);
		updatedTiddlers.push(newTiddler);
	});
	// Delete all source titles first. If the target is a source too (swap/cycle)
	// this prevents us from deleting the tiddler we have just created.
	$tw.utils.each(Object.keys(sourceTitles),function(title) {
		self.deleteTiddler(title);
	});
	// Add the renamed tiddlers
	$tw.utils.each(newTiddlers,function(item) {
		self.addTiddler(item.tiddler);
	});
	// Add the tiddlers whose references changed
	$tw.utils.each(updatedTiddlers,function(tiddler) {
		self.addTiddler(tiddler);
	});
	return {
		ok: true,
		renames: renames,
		changes: plan.changes || [],
		renamedTitles: newTiddlers.map(function(item) {
			return {from: item.oldTiddler.fields.title,to: item.tiddler.fields.title};
		}),
		updatedTitles: updatedTiddlers.map(function(tiddler) {
			return tiddler.fields.title;
		})
	};
}

/*
Rename one tiddler and relink every reference to it.
*/
function renameTiddler(fromTitle,toTitle,options) {
	fromTitle = $tw.utils.trim(fromTitle || "");
	toTitle = $tw.utils.trim(toTitle || "");
	if(!fromTitle || !toTitle || fromTitle === toTitle) {
		return {
			ok: true,
			renames: [],
			changes: []
		};
	}
	var plan = this.planRenameTiddlers([{from: fromTitle,to: toTitle}],options);
	return this.applyRenamePlan(plan,options);
}

/*
Rename a whole group of tiddlers, relinking all references in one pass.
*/
function renameTiddlers(renames,options) {
	var plan = this.planRenameTiddlers(renames,options);
	return this.applyRenamePlan(plan,options);
}

/*
Relink any references to a given tiddler without changing any titles.
*/
function relinkTiddler(fromTitle,toTitle,options) {
	fromTitle = $tw.utils.trim(fromTitle || "");
	toTitle = $tw.utils.trim(toTitle || "");
	options = options || {};
	if(fromTitle && toTitle && fromTitle !== toTitle) {
		options = $tw.utils.extend({},options,{relinkOnly: true});
		var plan = this.planRenameTiddlers([{from: fromTitle,to: toTitle}],options);
		return this.applyRenamePlan(plan,options);
	}
	return {
		ok: true,
		renames: [],
		changes: []
	};
}

exports.renameTiddler = renameTiddler;
exports.renameTiddlers = renameTiddlers;
exports.planRenameTiddlers = planRenameTiddlers;
exports.applyRenamePlan = applyRenamePlan;
exports.relinkTiddler = relinkTiddler;
