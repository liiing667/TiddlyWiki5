/*\
title: $:/core/modules/relinkers/fields.js
type: application/javascript
module-type: relinker

Relinks plain string fields whose entire value is the title of a renamed
tiddler. Tags and lists are handled by the tiddlers relinker and text by the
wikitext relinker, so they are excluded here.

Fields containing code, identifiers or metadata are never touched.

\*/

"use strict";

exports.name = "fields";

var EXCLUDED_FIELDS = Object.create(null);
$tw.utils.each([
	"title","text","tags","list","type","created","modified","modifier",
	"creator","revision","bag","plugin-type","module-type","draft.title",
	"draft.of","_canonical_uri","_is_skinny"
],function(field) {
	EXCLUDED_FIELDS[field] = true;
});

exports.plan = function(wiki,mapping,options) {
	options = options || {};
	if(options.dontRenameInFields) {
		return [];
	}
	var changes = [];
	wiki.each(function(tiddler,title) {
		var type = tiddler.fields.type || "";
		// Don't touch plugins or JavaScript modules
		if(tiddler.fields["plugin-type"] || type === "application/javascript") {
			return;
		}
		var fields = Object.create(null),
			changed = false;
		$tw.utils.each(tiddler.fields,function(value,field) {
			if(EXCLUDED_FIELDS[field] || field.charAt(0) === "_") {
				return;
			}
			if(typeof value === "string" && $tw.utils.hop(mapping,value) && mapping[value] !== value) {
				fields[field] = mapping[value];
				changed = true;
			}
		});
		if(changed) {
			$tw.utils.each(fields,function(value,field) {
				changes.push({
					title: title,
					field: field,
					value: value,
					original: tiddler.fields[field],
					details: [{
						kind: "field",
						field: field,
						before: tiddler.fields[field],
						after: value
					}]
				});
			});
		}
	});
	return changes;
};

exports.relink = function(wiki,fromTitle,toTitle,options) {
	var mapping = Object.create(null);
	mapping[fromTitle] = toTitle;
	var changes = this.plan(wiki,mapping,options || {});
	$tw.utils.each(changes,function(change) {
		var tiddler = wiki.getTiddler(change.title),
			fields = Object.create(null);
		fields[change.field] = change.value;
		var newTiddler = new $tw.Tiddler(tiddler,fields,wiki.getModificationFields());
		newTiddler = $tw.hooks.invokeHook("th-relinking-tiddler",newTiddler,tiddler);
		wiki.addTiddler(newTiddler);
	});
};

