/*\
title: $:/plugins/tiddlywiki/anthology-package/command/export-reading-package.js
type: application/javascript
module-type: command

Compatibility alias for the older "reading package" command name.
\*/

"use strict";

var implementation = require("$:/plugins/tiddlywiki/anthology-package/command/export-anthology.js");

exports.info = {
	name:"export-reading-package",
	synchronous:false,
	namedParameterMode:true
};
exports.Command = implementation.Command;
