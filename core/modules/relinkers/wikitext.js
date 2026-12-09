/*\
title: $:/core/modules/relinkers/wikitext.js
type: application/javascript
module-type: relinker

Relinks references inside the text of wikitext tiddlers.

Only formal references are rewritten:

* wiki links: [[Title]], [[text|Title]], CamelCaseWikiLinks
* transclusions: {{Title}}, {{Title!!field}}, {{Title||template}}
* images: [img[Title]], [img[text|Title]]
* widgets: <$link to="Title">, <$transclude tiddler="Title">,
  <$tiddler tiddler="Title">, <$image source="Title">

Literal text, code blocks and inline code are never changed. The parser's
source positions are used to splice only the exact title spans, which means
everything else in the tiddler text stays byte-for-byte identical.

The relinker exposes a `plan` method that returns proposed changes without
mutating the wiki. This is what allows a rename to be previewed and cancelled.

\*/

"use strict";

exports.name = "wikitext";

var WIKITEXT_TYPES = {
	"": true,
	"text/vnd.tiddlywiki": true
};

function isWikitextType(type) {
	return !!WIKITEXT_TYPES[type || ""];
}

function hasMapping(mapping,title) {
	return $tw.utils.hop(mapping,title) && mapping[title] !== title;
}

/*
Find the span occupied by an attribute value. Some attributes (eg wiki links)
report the exact value span, whereas widget attributes report the whole
`name="value"` attribute including its leading whitespace.
*/
function getAttributeValueSpan(text,attribute) {
	if(!attribute || attribute.start === undefined || attribute.end === undefined) {
		return null;
	}
	if(typeof attribute.value !== "string") {
		return null;
	}
	if(text.substring(attribute.start,attribute.end) === attribute.value) {
		return {start: attribute.start, end: attribute.end};
	}
	var attributeText = text.substring(attribute.start,attribute.end),
		index = attributeText.lastIndexOf(attribute.value);
	if(index !== -1) {
		return {
			start: attribute.start + index,
			end: attribute.start + index + attribute.value.length
		};
	}
	return null;
}

/*
Test whether a node is literal content that must never be relinked.
*/
function isLiteralNode(node) {
	if(node.type === "codeblock") {
		return true;
	}
	// Typed blocks are code examples rendered as text
	if(node.type === "void" && (node.parseType || node.text !== undefined)) {
		return true;
	}
	if(node.type === "element") {
		var tag = (node.tag || "").toLowerCase();
		return tag === "code" || tag === "pre" || tag === "script" ||
			tag === "style" || tag === "$codeblock" || tag === "$pre";
	}
	return false;
}

/*
Add a replacement for an exact title occurrence. When an attribute span is
given, locate the value inside the span so that quotes and attribute names
are preserved.
*/
function makeCollector(text,mapping) {
	var replacements = [];
	var collector = {
		replace: function(start,end,value,kind,node) {
			if(start === undefined || end === undefined || start >= end) {
				return;
			}
			if(text.substring(start,end) !== value) {
				var span = text.substring(start,end),
					index = span.lastIndexOf(value);
				if(index === -1) {
					return;
				}
				start = start + index;
				end = start + value.length;
			}
			if(!hasMapping(mapping,value)) {
				return;
			}
			replacements.push({
				start: start,
				end: end,
				value: mapping[value],
				before: value,
				kind: kind,
				rule: node && node.rule
			});
		},
		replaceAttribute: function(attribute,kind,node) {
			var span = getAttributeValueSpan(text,attribute);
			if(span) {
				collector.replace(span.start,span.end,attribute.value,kind,node);
			}
		},
		results: function() {
			return replacements;
		}
	};
	return collector;
}

/*
Handle the tiddler node generated for {{Title}} style transclusions. These
carry their title in an attribute without a source span, so recover the spans
from the node's own source slice.
*/
function collectTextReference(node,collector) {
	if(node.start === undefined || node.end === undefined) {
		return;
	}
	var sourceText = node._relinkSource || "",
		slice = sourceText.substring(node.start,node.end),
		match = /\{\{([^\{\}\|]*)(?:\|\|([^\|\{\}]+))?(?:\|([^\{\}]+))?\}\}/.exec(slice);
	if(!match) {
		return;
	}
	var textRef = $tw.utils.trim(match[1]),
		title = $tw.utils.parseTextReference(textRef).title,
		textRefOffset = match[1].indexOf(textRef),
		titleOffset = textRef.indexOf(title);
	if(title && titleOffset !== -1) {
		collector.replace(node.start + match.index + 2 + textRefOffset + titleOffset,
			node.start + match.index + 2 + textRefOffset + titleOffset + title.length,
			title,"transclude",node);
	}
	// The optional template after || is a title reference in its own right
	if(match[2]) {
		var template = $tw.utils.trim(match[2]),
			templateOffset = match[2].indexOf(template);
		if(template && templateOffset !== -1) {
			var prefixLength = 2 + match[1].length + 2 + templateOffset;
			collector.replace(node.start + match.index + prefixLength,
				node.start + match.index + prefixLength + template.length,
				template,"transclude-template",node);
		}
	}
}

function collectNode(node,parent,collector) {
	if(!node || isLiteralNode(node)) {
		return;
	}
	switch(node.type) {
		case "link":
			var to = node.attributes && node.attributes.to;
			if(to && typeof to.value === "string") {
				if(to.start !== undefined && to.end !== undefined) {
					collector.replaceAttribute(to,"link",node);
				} else if(node.children && node.children[0] && node.children[0].start !== undefined) {
					collector.replace(node.children[0].start,node.children[0].end,to.value,"link",node);
				} else if(node.start !== undefined && node.end !== undefined) {
					collector.replace(node.start,node.end,to.value,"link",node);
				}
			}
			break;
		case "image":
			var source = node.attributes && node.attributes.source;
			if(source && typeof source.value === "string") {
				collector.replaceAttribute(source,"image",node);
			}
			break;
		case "tiddler":
			var tiddlerAttribute = node.attributes && node.attributes.tiddler;
			if(tiddlerAttribute && typeof tiddlerAttribute.value === "string" &&
					tiddlerAttribute.start !== undefined) {
				collector.replaceAttribute(tiddlerAttribute,"tiddler",node);
			} else {
				collectTextReference(node,collector);
			}
			break;
		case "transclude":
			var transcludeTiddler = node.attributes && node.attributes["$tiddler"],
				transcludeAttribute = node.attributes && node.attributes.tiddler;
			if(transcludeTiddler && typeof transcludeTiddler.value === "string" &&
					transcludeTiddler.start !== undefined) {
				collector.replaceAttribute(transcludeTiddler,"transclude",node);
			}
			if(transcludeAttribute && typeof transcludeAttribute.value === "string" &&
					transcludeAttribute.start !== undefined) {
				collector.replaceAttribute(transcludeAttribute,"transclude",node);
			}
			// Nested {{Title}} nodes are handled by their tiddler parent; the
			// generated $tiddler attribute has no source span of its own.
			break;
	}
	if(node.children) {
		$tw.utils.each(node.children,function(child) {
			collectNode(child,node,collector);
		});
	}
}

function setSourceOnNodes(nodes,source) {
	$tw.utils.each(nodes,function(node) {
		node._relinkSource = source;
		if(node.children) {
			setSourceOnNodes(node.children,source);
		}
	});
}

/*
Rewrite a single tiddler's text. Returns the new text, or null if nothing
formal referred to a renamed title.
*/
function relinkText(text,mapping,type) {
	if(!text) {
		return null;
	}
	var parser = $tw.wiki.parseText(type || "text/vnd.tiddlywiki",text,{}),
		collector = makeCollector(text,mapping);
	// Stash the source on the nodes that need to recover their own spans
	setSourceOnNodes(parser.tree,text);
	$tw.utils.each(parser.tree,function(node) {
		collectNode(node,null,collector);
	});
	var replacements = collector.results();
	if(replacements.length === 0) {
		return null;
	}
	// Apply from the end so that earlier positions stay valid
	replacements.sort(function(a,b) {
		return a.start - b.start;
	});
	var result = "",
		position = 0,
		applied = [];
	$tw.utils.each(replacements,function(replacement) {
		if(replacement.start < position) {
			return;
		}
		result += text.substring(position,replacement.start) + replacement.value;
		position = replacement.end;
		applied.push(replacement);
	});
	result += text.substring(position);
	return {
		text: result,
		replacements: applied
	};
}

exports.plan = function(wiki,mapping,options) {
	options = options || {};
	if(options.dontRenameInText) {
		return [];
	}
	var changes = [],
		fromTitles = Object.keys(mapping);
	if(fromTitles.length === 0) {
		return changes;
	}
	// A cheap substring pre-filter means that with a large wiki only the
	// handful of tiddlers that could possibly be affected are parsed.
	wiki.each(function(tiddler,title) {
		var text = tiddler.fields.text,
			type = tiddler.fields.type || "text/vnd.tiddlywiki";
		if(!text || !isWikitextType(type) || tiddler.fields["plugin-type"]) {
			return;
		}
		var couldMatch = false;
		for(var t=0; t<fromTitles.length; t++) {
			if(text.indexOf(fromTitles[t]) !== -1) {
				couldMatch = true;
				// A later parse decides whether it was a formal reference
				break;
			}
		}
		if(!couldMatch) {
			return;
		}
		var result = relinkText(text,mapping,type);
		if(result) {
			changes.push({
				title: title,
				field: "text",
				value: result.text,
				original: text,
				details: result.replacements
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
			newTiddler = new $tw.Tiddler(tiddler,{text: change.value},wiki.getModificationFields());
		newTiddler = $tw.hooks.invokeHook("th-relinking-tiddler",newTiddler,tiddler);
		wiki.addTiddler(newTiddler);
	});
};

