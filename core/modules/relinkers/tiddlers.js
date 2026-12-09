/*\
title: $:/core/modules/relinkers/tiddlers.js
type: application/javascript
module-type: relinker

Relinks the tags and list fields of tiddlers.

Calls a tw-relinking-tiddler hook for every altered tiddler.

\*/

exports.name = "tiddlers";

/*
Map each entry in a list field through the mapping. Entries not present in the
mapping keep their original value, so a simultaneous swap (A->B, B->A) comes
out correctly rather than as two sequential replacements.
*/
function mapList(list,mapping) {
	var result = [],
		seen = Object.create(null),
		changed = false;
	$tw.utils.each(list,function(title) {
		var mapped = $tw.utils.hop(mapping,title) ? mapping[title] : title;
		if(mapped !== title) {
			changed = true;
		}
		if(!seen[mapped]) {
			seen[mapped] = true;
			result.push(mapped);
		} else if(mapped === title) {
			// Preserve pre-existing duplicates when nothing was renamed
			result.push(mapped);
		} else {
			changed = true;
		}
	});
	return changed ? result : list;
}

exports.plan = function(wiki,mapping,options) {
	options = options || {};
	var changes = [];
	wiki.each(function(tiddler,title) {
		var type = tiddler.fields.type || "";
		// Don't touch plugins or JavaScript modules
		if(!tiddler.fields["plugin-type"] && type !== "application/javascript") {
			var tags = tiddler.fields.tags ? tiddler.fields.tags.slice(0) : undefined,
				list = tiddler.fields.list ? tiddler.fields.list.slice(0) : undefined,
				fields = Object.create(null),
				isModified = false;
			if(!options.dontRenameInTags) {
				if(tags) {
					var newTags = mapList(tags,mapping);
					if(newTags !== tags) {
						fields.tags = newTags;
						isModified = true;
					}
				}
			}
			if(!options.dontRenameInLists) {
				if(list) {
					var newList = mapList(list,mapping);
					if(newList !== list) {
						fields.list = newList;
						isModified = true;
					}
				}
			}
			if(isModified) {
				$tw.utils.each(fields,function(value,field) {
					changes.push({
						title: title,
						field: field,
						value: value,
						original: tiddler.fields[field],
						details: [{
							kind: field,
							before: tiddler.fields[field],
							after: value
						}]
					});
				});
			}
		}
	});
	return changes;
};

exports.relink = function(wiki,fromTitle,toTitle,options) {
	var mapping = Object.create(null);
	mapping[fromTitle] = toTitle;
	var changes = this.plan(wiki,mapping,options || {});
	$tw.utils.each(changes,function(change) {
		var fields = Object.create(null);
		fields[change.field] = change.value;
		var tiddler = wiki.getTiddler(change.title),
			newTiddler = new $tw.Tiddler(tiddler,fields,wiki.getModificationFields());
		newTiddler = $tw.hooks.invokeHook("th-relinking-tiddler",newTiddler,tiddler);
		wiki.addTiddler(newTiddler);
	});
};
