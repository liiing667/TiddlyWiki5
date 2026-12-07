/*\
title: test-server-put-tiddler.js
type: application/javascript
tags: [[$:/tags/test-spec]]

Tests for the conditional commit logic of the PUT tiddler route: saves that
echo a stale base revision are rejected with a 412 conflict carrying the
current server version, while saves against the current revision (or with
no condition at all) succeed.

\*/
"use strict";

if($tw.node) {

	describe("PUT tiddler route conditional commits",function() {

		var route = require("$:/core/modules/server/routes/put-tiddler.js");

		function put(title,fields) {
			var response = {
				statusCode: null,
				headers: null,
				body: null,
				writeHead: function(code,msg,headers) {
					this.statusCode = code;
					this.headers = headers || {};
				},
				end: function(data) {
					this.body = data;
				}
			};
			route.handler({},response,{
				params: [encodeURIComponent(title)],
				data: JSON.stringify(fields),
				wiki: $tw.wiki
			});
			return response;
		}

		it("accepts a save against the current revision",function() {
			$tw.wiki.addTiddler({title: "TestPutConditional",text: "original"});
			var revision = $tw.wiki.getChangeCount("TestPutConditional").toString(),
				response = put("TestPutConditional",{title: "TestPutConditional",text: "updated",revision: revision});
			expect(response.statusCode).toBe(204);
			expect($tw.wiki.getTiddlerText("TestPutConditional")).toBe("updated");
		});

		it("rejects a save against a stale revision and returns the server version",function() {
			$tw.wiki.addTiddler({title: "TestPutConflict",text: "original"});
			var staleRevision = $tw.wiki.getChangeCount("TestPutConflict").toString();
			// Someone else saves first
			$tw.wiki.addTiddler({title: "TestPutConflict",text: "someone else"});
			var response = put("TestPutConflict",{title: "TestPutConflict",text: "my edit",revision: staleRevision});
			expect(response.statusCode).toBe(412);
			// The server version is untouched
			expect($tw.wiki.getTiddlerText("TestPutConflict")).toBe("someone else");
			// The 412 body carries the current server version and revision
			var conflict = JSON.parse(response.body);
			expect(conflict.text).toBe("someone else");
			expect(conflict.revision).toBe($tw.wiki.getChangeCount("TestPutConflict").toString());
			// A rebased save is then accepted
			response = put("TestPutConflict",{title: "TestPutConflict",text: "my edit",revision: conflict.revision});
			expect(response.statusCode).toBe(204);
			expect($tw.wiki.getTiddlerText("TestPutConflict")).toBe("my edit");
		});

		it("accepts saves with no revision condition",function() {
			var response = put("TestPutUnconditional",{title: "TestPutUnconditional",text: "no condition"});
			expect(response.statusCode).toBe(204);
			expect($tw.wiki.getTiddlerText("TestPutUnconditional")).toBe("no condition");
		});

		it("still rejects stale skinny saves while accepting current ones",function() {
			$tw.wiki.addTiddler({title: "TestPutSkinny",text: "keep me"});
			var revision = $tw.wiki.getChangeCount("TestPutSkinny").toString();
			var response = put("TestPutSkinny",{title: "TestPutSkinny",_is_skinny: "yes",revision: revision});
			expect(response.statusCode).toBe(204);
			expect($tw.wiki.getTiddlerText("TestPutSkinny")).toBe("keep me");
			response = put("TestPutSkinny",{title: "TestPutSkinny",_is_skinny: "yes",revision: revision});
			expect(response.statusCode).toBe(412);
		});

	});

}
