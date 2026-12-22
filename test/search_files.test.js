'use strict';

const { test, before, after } = require( 'node:test' );
const assert  = require( 'node:assert' );
const fs      = require( 'fs-extra' );
const { desk, rootDir, cleanup } = require( '../test-assets/helpers.js' );

async function run ( params ) {

	return await desk.execute( Object.assign(
		{ action : 'search_files', silent : true, stdout : true }, params ) );

}

before( async () => {

	await fs.outputFile( rootDir + '/data/alpha.txt', 'hello desk\nsecond line' );
	await fs.outputFile( rootDir + '/data/nested/gamma.obj', 'v 0 0 0\n' );
	await fs.outputFile( rootDir + '/data/binary.bin', Buffer.from( [ 0, 1, 2, 0, 65 ] ) );
	await fs.outputFile( rootDir + '/code/beta.json', '{ "name" : "desk" }\n' );

} );

after( cleanup );

test( 'search_files is declared and valid', () => {

	const action = desk.getSettings().actions.search_files;
	assert.ok( action, 'search_files action is declared' );
	assert.strictEqual( action.js, 'search_files' );
	assert.ok( action.voidAction );

} );

test( 'search_files finds literal matches over the default roots (data, code)', async () => {

	const res = await run( { query : 'desk' } );

	assert.ok( res.status.startsWith( 'OK' ) );
	assert.strictEqual( res.stdout.matched, 2 );
	assert.strictEqual( res.stdout.files, 2 );
	assert.deepStrictEqual( res.stdout.searched, [ 'data', 'code' ] );

	const files = res.stdout.hits.map( hit => hit.file ).sort();
	assert.deepStrictEqual( files, [ 'code/beta.json', 'data/alpha.txt' ] );
	assert.strictEqual( res.stdout.truncated, false );

} );

test( 'search_files respects roots and glob', async () => {

	const res = await run( { query : 'desk', roots : [ 'data' ], glob : '**/*.txt' } );

	assert.strictEqual( res.stdout.matched, 1 );
	assert.strictEqual( res.stdout.files, 1 );
	assert.deepStrictEqual( res.stdout.hits[ 0 ].file, 'data/alpha.txt' );

} );

test( 'search_files skips binary files', async () => {

	const res = await run( { query : 'desk', roots : [ 'data' ], glob : '**/*.bin' } );

	assert.strictEqual( res.stdout.matched, 0 );
	assert.strictEqual( res.stdout.files, 0 );

} );

test( 'search_files supports case_sensitive', async () => {

	const res = await run( { query : 'DESK' } );

	assert.strictEqual( res.stdout.matched, 2 );
	const res2 = await run( { query : 'DESK', case_sensitive : 'true' } );
	assert.strictEqual( res2.stdout.matched, 0 );

} );

test( 'search_files supports regex and context lines', async () => {

	const res = await run( { query : '^second', regex : 'true', context : '1' } );

	assert.strictEqual( res.stdout.matched, 1 );
	assert.strictEqual( res.stdout.hits[ 0 ].line, 2 );
	assert.deepStrictEqual( res.stdout.hits[ 0 ].context, [ 'hello desk', 'second line' ] );

} );

test( 'search_files caps hits at max and reports truncated', async () => {

	const res = await run( { query : 'l', roots : [ 'data' ], max : '1' } );

	assert.strictEqual( res.stdout.hits.length, 1 );
	assert.strictEqual( res.stdout.matched, 2 );
	assert.strictEqual( res.stdout.truncated, true );

} );

test( 'search_files rejects a missing query', async () => {

	const res = await run( {} );

	assert.ok( String( res.error.message ).includes( 'query' ) );

} );
