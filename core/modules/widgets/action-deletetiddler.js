/*\
title: $:/core/modules/widgets/action-deletetiddler.js
type: application/javascript
module-type: widget

Action widget to delete a tiddler.

\*/

"use strict";

var Widget = require("$:/core/modules/widgets/widget.js").widget;

var DeleteTiddlerWidget = function(parseTreeNode,options) {
	this.initialise(parseTreeNode,options);
};

/*
Inherit from the base widget class
*/
DeleteTiddlerWidget.prototype = new Widget();

/*
Render this widget into the DOM
*/
DeleteTiddlerWidget.prototype.render = function(parent,nextSibling) {
	this.computeAttributes();
	this.execute();
};

/*
Compute the internal state of the widget
*/
DeleteTiddlerWidget.prototype.execute = function() {
	this.actionFilter = this.getAttribute("$filter");
	this.actionTiddler = this.getAttribute("$tiddler");
};

/*
Refresh the widget by ensuring our attributes are up to date
*/
DeleteTiddlerWidget.prototype.refresh = function(changedTiddlers) {
	var changedAttributes = this.computeAttributes();
	if(changedAttributes["$filter"] || changedAttributes["$tiddler"]) {
		this.refreshSelf();
		return true;
	}
	return this.refreshChildren(changedTiddlers);
};

/*
Invoke the action associated with this widget
*/
DeleteTiddlerWidget.prototype.invokeAction = function(triggeringWidget,event) {
	var self = this,
		tiddlers = [];
	if(this.actionFilter) {
		tiddlers = this.wiki.filterTiddlers(this.actionFilter,this);
	}
	if(this.actionTiddler) {
		tiddlers.push(this.actionTiddler);
	}
	// Split the tiddlers into ephemeral ones, which are deleted outright, and
	// content tiddlers, which are moved to the trash so they can be restored
	var trashable = [];
	$tw.utils.each(tiddlers,function(title) {
		var tiddler = self.wiki.getTiddler(title);
		if(isEphemeralTiddler(title,tiddler)) {
			self.wiki.deleteTiddler(title);
		} else {
			trashable.push(title);
		}
	});
	if(trashable.length > 0) {
		this.wiki.trashTiddlers(trashable);
	}
	return true; // Action was invoked
};

/*
Ephemeral tiddlers (temporary state and drafts) are not worth keeping in the
trash and are deleted outright
*/
function isEphemeralTiddler(title,tiddler) {
	return title.indexOf("$:/temp") === 0 || title.indexOf("$:/state") === 0 || !!(tiddler && tiddler.fields["draft.of"]);
}

exports["action-deletetiddler"] = DeleteTiddlerWidget;
