/**
 * search_files — grep-style text search over the server's allowed dataDirs.
 *
 * A DESK "module action" (declared in lib/includes/base.json under the name
 * "search_files"), runnable over the socket / HTTP / the desk-ui client just
 * like any other action. Results are confined to the configured dataDirs
 * (data, code, home, ... plus any extension-declared dirs such as `apidata`),
 * so existing path validation applies and a future per-key dataDir scope
 * (agent-control-plan Phase 1) will restrict search automatically.
 *
 * Engine: pure-Node scan (line + literal/regex match), no binary dependency.
 * Hidden files are included; binary files (NUL bytes) and files larger than
 * MAX_FILE_SIZE are skipped.
 *
 * Paths are returned relative to the desk root, prefixed with their dataDir
 * name (e.g. `data/alpha.txt`, `apidata/desk/THREE/Container.json`) — the same
 * form desk-ui expects, so results can be handed straight to
 * desk.FileSystem.readFile / readURL without any server-side translation.
 */
const fs   = require( 'fs-extra' );
const path = require( 'path' );
const config = require( '../config.js' );

const MAX_FILE_SIZE = 64 * 1024 * 1024;
const MAX_DIRS = 2000;

// ---------------------------------------------------------------------------
// tiny glob matcher: supports `**`, `*` and `?` on the relative path
// ---------------------------------------------------------------------------

function segmentToRegExp ( pattern ) {

	let out = '';
	for ( let char of pattern ) {

		if ( char === '*' ) out += '[^/]*';
		else if ( char === '?' ) out += '[^/]';
		else out += char.replace( /[.+^${}()|[\]\\]/g, '\\$&' );

	}
	return out;

}

function matchPattern ( relPath, pattern ) {

	const pathSegs = relPath.split( '/' );
	const patSegs = pattern.split( '/' ).filter( seg => seg !== '' );
	if ( patSegs.length === 0 ) return true;

	// DP over pattern segments. '**' matches zero or more path segments.
	let prev = new Array( pathSegs.length + 1 ).fill( false );
	prev[ 0 ] = true;

	for ( let p = 0; p < patSegs.length; p++ ) {

		const cur = new Array( pathSegs.length + 1 ).fill( false );
		const seg = patSegs[ p ];

		if ( seg === '**' ) {

			for ( let i = 0; i < prev.length; i++ )
				if ( prev[ i ] ) for ( let j = i; j <= pathSegs.length; j++ ) cur[ j ] = true;

		} else {

			const re = new RegExp( '^' + segmentToRegExp( seg ) + '$' );
			for ( let i = 0; i < prev.length; i++ )
				if ( prev[ i ] && i < pathSegs.length && re.test( pathSegs[ i ] ) ) cur[ i + 1 ] = true;

		}

		prev = cur;

	}
	return prev[ pathSegs.length ];

}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function isBinary ( text ) {

	return text.slice( 0, 8192 ).indexOf( '\u0000' ) !== -1;

}

function toBool ( value ) {

	return value === true || value === 'true';

}

function matchLine ( line, matcher ) {

	if ( matcher.literal ) {

		return matcher.caseSensitive ?
			line.indexOf( matcher.needle ) !== -1 :
			line.toLowerCase().indexOf( matcher.needle ) !== -1;

	}
	// runtime error is caught once at setup time, this is just a test
	matcher.re.lastIndex = 0;
	return matcher.re.test( line );

}

// ---------------------------------------------------------------------------
// the scanner
// ---------------------------------------------------------------------------

async function searchFile ( abs, rel, prefix, search, opt ) {

	if ( !matchPattern( rel, opt.glob ) ) return;

	let stat;
	try { stat = await fs.stat( abs ); } catch ( e ) { return; }
	if ( stat.size > MAX_FILE_SIZE ) return;

	let content;
	try { content = await fs.readFile( abs, 'utf8' ); }
	catch ( e ) { return; }
	if ( isBinary( content ) ) return;

	search.filesScanned++;

	const lines = content.split( /\r?\n/ );
	let fileMatches = 0;

	for ( let i = 0; i < lines.length; i++ ) {

		if ( !matchLine( lines[ i ], opt.matcher ) ) continue;
		fileMatches++;
		search.matched++;

		if ( search.hits.length < opt.max ) {

			const entry = { file : prefix ? prefix + '/' + rel : rel,
				line : i + 1, text : lines[ i ] };
			if ( opt.context > 0 ) {

				entry.context = lines.slice( Math.max( 0, i - opt.context ),
					Math.min( lines.length, i + opt.context + 1 ) );

			}
			search.hits.push( entry );

		}

	}

	if ( fileMatches === 0 ) return;

	search.files++;
	if ( Object.keys( search.dirs ).length < MAX_DIRS )
		search.dirs[ prefix ? prefix + '/' + rel : rel ] = fileMatches;
	else search.dirsTruncated = true;

}

async function walk ( absDir, relPath, prefix, rootReal, search, opt ) {

	let entries;
	try { entries = await fs.readdir( absDir, { withFileTypes : true } ); }
	catch ( e ) { return; }

	for ( let entry of entries ) {

		const abs = path.join( absDir, entry.name );
		const rel = relPath ? relPath + '/' + entry.name : entry.name;

		if ( entry.isDirectory() ) {

			await walk( abs, rel, prefix, rootReal, search, opt );
			continue;

		}

		if ( entry.isSymbolicLink() ) {

			// only follow links that stay inside the searched root
			let stat, real;
			try { stat = await fs.stat( abs ); real = await fs.realpath( abs ); }
			catch ( e ) { continue; }
			if ( !( real === rootReal || real.startsWith( rootReal + path.sep ) ) ) continue;
			if ( stat.isDirectory() ) await walk( abs, rel, prefix, rootReal, search, opt );
			else await searchFile( abs, rel, prefix, search, opt );
			continue;

		}

		if ( entry.isFile() ) await searchFile( abs, rel, prefix, search, opt );

	}

}

// ---------------------------------------------------------------------------
// the action
// ---------------------------------------------------------------------------

exports.execute = async function ( parameters ) {

	const start = new Date();
	const query = parameters.query;

	if ( typeof query !== 'string' || query.length === 0 )
		throw 'search_files parameter "query" is required';

	const caseSensitive = toBool( parameters.case_sensitive );
	const regex = toBool( parameters.regex );
	const context = Math.max( 0, parseInt( parameters.context || '0', 10 ) || 0 );
	const max = Math.max( 1, parseInt( parameters.max || '200', 10 ) || 200 );

	let glob = parameters.glob;
	if ( typeof glob !== 'string' || glob.length === 0 ) glob = '**';
	glob = glob.replace( /\\/g, '/' );
	if ( glob.indexOf( '/' ) === -1 ) glob = '**/' + glob;

	let matcher;
	if ( regex ) {

		try { matcher = { re : new RegExp( query, caseSensitive ? '' : 'i' ) }; }
		catch ( e ) { throw 'invalid regex : ' + e.message; }

	} else {

		matcher = {
			literal : true,
			caseSensitive,
			needle : caseSensitive ? query : query.toLowerCase()
		};

	}

	const dataDirs = ( config.getSettings() || {} ).dataDirs || {};
	const requested = Array.isArray( parameters.roots ) ?
		parameters.roots.filter( r => typeof r === 'string' && r.length > 0 ) :
		[];
	const roots = requested.length ? requested : [ 'data', 'code' ];

	const search = {
		query,
		searched : [],
		ignored : [],
		matched : 0,
		files : 0,
		filesScanned : 0,
		hitLimit : max,
		truncated : false,
		dirsTruncated : false,
		hits : [],
		dirs : {}
	};

	const opt = { matcher, glob, context, max };

	for ( let root of roots ) {

		let src = dataDirs[ root ];
		if ( !src ) { search.ignored.push( root + ' : not a dataDir' ); continue; }
		if ( typeof src === 'object' ) src = src.path;

		const rootPath = src.startsWith( '/' ) ? src : config.fullPath( src );
		let real;
		try { real = await fs.realpath( rootPath ); }
		catch ( e ) { search.ignored.push( root + ' : not found' ); continue; }

		search.searched.push( root );
		await walk( real, '', root, real, search, opt );

	}

	if ( search.hits.length === max && search.matched > max )
		search.truncated = true;

	search.duration = new Date() - start;
	return search;

};
