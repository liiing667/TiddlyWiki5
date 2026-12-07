/*\
title: $:/core/modules/server/routes/put-tiddler.js
type: application/javascript
module-type: route

PUT /recipes/default/tiddlers/:title

\*/
"use strict";

exports.methods = ["PUT"];

exports.path = /^\/recipes\/default\/tiddlers\/(.+)$/;

exports.info = {
	priority: 100
};

exports.handler = function(request,response,state) {
	var title = $tw.utils.decodeURIComponentSafe(state.params[0]),
		fields = $tw.utils.parseJSONSafe(state.data);
	// Pull up any subfields in the `fields` object
	if(fields.fields) {
		$tw.utils.each(fields.fields,function(field,name) {
			fields[name] = field;
		});
		delete fields.fields;
	}
	// Extract the base revision that the client is saving against, if any.
	// The client echoes the revision of the server tiddler that its changes
	// are based on, so that we can reject saves that would silently
	// overwrite changes made by someone else in the meantime
	var baseRevision = fields.revision;
	if(fields.revision) {
		delete fields.revision;
	}
	// If this is a skinny tiddler, it means the client never got the full
	// version of the tiddler to edit. So we must preserve whatever text
	// already exists on the server, or else we'll inadvertently delete it.
	if(fields._is_skinny !== undefined) {
		var tiddler = state.wiki.getTiddler(title);
		if(tiddler) {
			fields.text = tiddler.fields.text;
		}
		delete fields._is_skinny;
	}
	// Conditional commit: if the client supplied a base revision then it must
	// match the current server revision, otherwise the save is rejected as a
	// conflict, and the current server version is returned so that the client
	// can offer both versions to the user
	var currentRevision = state.wiki.getChangeCount(title).toString();
	if(baseRevision !== undefined && baseRevision !== null && baseRevision !== "" && baseRevision.toString() !== currentRevision) {
		var conflictFields = {title: title};
		var currentTiddler = state.wiki.getTiddler(title);
		if(currentTiddler) {
			var knownFields = [
				"bag", "created", "creator", "modified", "modifier", "permissions", "recipe", "revision", "tags", "text", "title", "type", "uri"
			];
			$tw.utils.each(currentTiddler.fields,function(field,name) {
				var value = currentTiddler.getFieldString(name);
				if(knownFields.indexOf(name) !== -1) {
					conflictFields[name] = value;
				} else {
					conflictFields.fields = conflictFields.fields || {};
					conflictFields.fields[name] = value;
				}
			});
		}
		conflictFields.revision = currentRevision;
		conflictFields.bag = "default";
		response.writeHead(412, "Precondition Failed",{
			Etag: "\"default/" + encodeURIComponent(title) + "/" + currentRevision + ":\"",
			"Content-Type": "application/json"
		});
		response.end(JSON.stringify(conflictFields));
		return;
	}
	state.wiki.addTiddler(new $tw.Tiddler(fields,{title: title}));
	var changeCount = state.wiki.getChangeCount(title).toString();
	response.writeHead(204, "OK",{
		Etag: "\"default/" + encodeURIComponent(title) + "/" + changeCount + ":\"",
		"Content-Type": "text/plain"
	});
	response.end();
};
