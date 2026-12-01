<?php

namespace Typemill\Controllers;

use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Message\ResponseInterface as Response;
use Slim\Routing\RouteContext;
use Typemill\Models\Multilang;
use Typemill\Models\Meta;
use Typemill\Models\Navigation;
use Typemill\Models\StorageWrapper;
use Typemill\Models\Validation;
use Typemill\Static\Translations;

class ControllerApiMultilang extends Controller
{
	protected $navigation = false;

	protected $extended = false;

	protected $multilangIndex = false;

	protected $urlinfo = false;

	protected $langattr = false;

    # used for author environment (api based)
	public function getMultilangIndex(Request $request, Response $response, $args)
	{
		$params 			= $request->getQueryParams();

		# validate input
		$validate			= new Validation();
		$validInput 		= $validate->articleUrl($params);
		if($validInput !== true)
		{
			$errors 		= $validate->returnFirstValidationErrors($validInput);
			$response->getBody()->write(json_encode([
				'message' 	=> reset($errors),
				'errors' 	=> $errors
			]));

			return $response->withHeader('Content-Type', 'application/json')->withStatus(400);
		}

		$navigation             = new Navigation(); 
		if(!$navigation->checkProjectSettings($this->settings) OR $this->settings['projects'] !== 'languages')
		{
			$response->getBody()->write(json_encode([
				'message' => Translations::translate('multilanguage is not activated'),
			]));

			return $response->withHeader('Content-Type', 'application/json')->withStatus(404);
		}
        $navigation->setProject($this->settings, $params['url']);
        $project 				= $navigation->getProject();

        $multilang 				= new Multilang();
		$multilangIndex         = $multilang->getMultilangIndex();
        if(!$multilangIndex)
        {
        	# no index yet, so create a fresh one from the filesystem
        	$urlinfo 			= $this->c->get('urlinfo');
        	$multilangIndex 	= $multilang->createFreshIndex($this->settings, $urlinfo);
            if(!$multilangIndex)
            {
				$response->getBody()->write(json_encode([
					'message' => Translations::translate('could not create multilangindex'),
				]));

				return $response->withHeader('Content-Type', 'application/json')->withStatus(404);            	
            }
        }

		# if the user is restricted to certain folders (folderaccess), filter the index for the response (task 11)
		$folderaccess 	= $this->getFolderAccess($request->getAttribute('c_username'));
		if($folderaccess)
		{
			$multilangIndex = $multilang->filterIndexForFolderAccess($multilangIndex, $folderaccess);
		}

		$response->getBody()->write(json_encode([
			'multilangIndex' 			=> $multilangIndex, 
		]));

		return $response->withHeader('Content-Type', 'application/json');
	}

    # used for author environment (api based)
	public function getMultilang(Request $request, Response $response, $args)
	{
		$params 			= $request->getQueryParams();

		# validate input
		$validate			= new Validation();
		$validInput 		= $validate->multilangGet($params);
		if($validInput !== true)
		{
			$errors 		= $validate->returnFirstValidationErrors($validInput);
			$response->getBody()->write(json_encode([
				'message' 	=> reset($errors),
				'errors' 	=> $errors
			]));

			return $response->withHeader('Content-Type', 'application/json')->withStatus(400);
		}

		$navigation             = new Navigation(); 
		if(!$navigation->checkProjectSettings($this->settings) OR $this->settings['projects'] !== 'languages')
		{
			$response->getBody()->write(json_encode([
				'message' => Translations::translate('multilanguage is not activated'),
			]));

			return $response->withHeader('Content-Type', 'application/json')->withStatus(404);
		}
        $navigation->setProject($this->settings, $params['url']);
        $project 				= $navigation->getProject();

        $multilang 				= new Multilang();
		$multilangIndex         = $multilang->getMultilangIndex();
        if(!$multilangIndex)
        {
        	# no index yet, so create a fresh one from the filesystem
        	$urlinfo 			= $this->c->get('urlinfo');
        	$multilangIndex 	= $multilang->createFreshIndex($this->settings, $urlinfo);
            if(!$multilangIndex)
            {
				$response->getBody()->write(json_encode([
					'message' => Translations::translate('could not create multilangindex'),
				]));

				return $response->withHeader('Content-Type', 'application/json')->withStatus(404);            	
            }
        }

		# if the user is restricted to certain folders (folderaccess), filter the index for the response (task 11)
		$folderaccess 	= $this->getFolderAccess($request->getAttribute('c_username'));
		if($folderaccess)
		{
			$multilangIndex = $multilang->filterIndexForFolderAccess($multilangIndex, $folderaccess);
		}

        # if it is the base page
        if(!$project)
        {
			$multilangData       	= $multilang->getMultilangData($params['pageid'], $multilangIndex);
			$multilangDefinitions  	= $multilang->getMultilangDefinitions($this->settings, $params['pageid'], $multilangIndex);
        }
        else
        {
        	# it is a language
        	if($params['translationfor'])
        	{
        		# and is related to a base page
				$multilangData       	= $multilang->getMultilangData($params['translationfor'], $multilangIndex);
				$multilangDefinitions  	= $multilang->getMultilangDefinitions($this->settings, $params['translationfor'], $multilangIndex);
        	}
        	else
        	{
        		# and is not related to a base page
        		$multilangData = false;
        		$multilangDefinitions = false;
        	}
        }

        if($multilangData && isset($multilangData['parent']) && $multilangData['parent'])
        {
        	$multilangData['parent'] = $multilang->getMultilangData($multilangData['parent'], $multilangIndex);
        }

		$response->getBody()->write(json_encode([
			'multilangData' 			=> $multilangData, 
			'multilangDefinitions'		=> $multilangDefinitions, 
			'project' 					=> $project
		]));

		return $response->withHeader('Content-Type', 'application/json');
	}

    # used for author environment
	public function createMultilang(Request $request, Response $response, $args)
	{
		$baselang 			= $this->settings['baseprojectid'] ?? false;
		$params 			= $request->getParsedBody();

		# validate input
		$validate			= new Validation();
		$validInput 		= $validate->multilangCreate($params);
		if($validInput !== true)
		{
			$errors 		= $validate->returnFirstValidationErrors($validInput);
			$response->getBody()->write(json_encode([
				'message' 	=> reset($errors),
				'errors' 	=> $errors
			]));

			return $response->withHeader('Content-Type', 'application/json')->withStatus(400);
		}

		$pageid				= $params['pageid'];
		$lang 				= $params['lang'];
		$path 				= $params['path'];

		# check if lang is defined in the project settings
		if($lang == $baselang OR !isset($this->settings['projectinstances'][$lang]))
		{
			$response->getBody()->write(json_encode([
				'message' => Translations::translate('language is not defined in the project settings'),
			]));

			return $response->withHeader('Content-Type', 'application/json')->withStatus(400);
		}

		$navigation = new Navigation(); 
		if(!$navigation->checkProjectSettings($this->settings) OR $this->settings['projects'] !== 'languages')
		{
			$response->getBody()->write(json_encode([
				'message' => Translations::translate('multilanguage is not activated'),
			]));

			return $response->withHeader('Content-Type', 'application/json')->withStatus(404);
		}

        $multilang 			= new Multilang();
		$multilangIndex 	= $multilang->getMultilangIndex();
        if(!$multilangIndex)
        {
        	# no index yet, so create a fresh one from the filesystem
        	$urlinfo 		= $this->c->get('urlinfo');
        	$multilangIndex = $multilang->createFreshIndex($this->settings, $urlinfo);
        	if(!$multilangIndex)
        	{
				$response->getBody()->write(json_encode([
					'message' => Translations::translate('could not create multilangindex'),
				]));

				return $response->withHeader('Content-Type', 'application/json')->withStatus(404);
        	}
        }

		$multilangData 	= $multilang->getMultilangData($pageid, $multilangIndex);
        if(!$multilangData)
        {
        	# the index might be outdated, so recreate it from the filesystem and retry once
        	$urlinfo 		= $this->c->get('urlinfo');
        	$multilangIndex = $multilang->createFreshIndex($this->settings, $urlinfo);
        	$multilangData 	= $multilang->getMultilangData($pageid, $multilangIndex);

        	if(!$multilangIndex)
        	{
				$response->getBody()->write(json_encode([
					'message' => Translations::translate('could not create multilangindex'),
				]));

				return $response->withHeader('Content-Type', 'application/json')->withStatus(404);
        	}

        	if(!$multilangData)
        	{
				$response->getBody()->write(json_encode([
					'message' => Translations::translate('We did not find the page id in the multilangindex'),
				]));

				return $response->withHeader('Content-Type', 'application/json')->withStatus(404);
        	}
        }

		# the source page is read for the copy, so check the folderaccess scope of the user first (task 24)
		if(!$this->urlIsWithinFolderScope($request->getAttribute('c_username'), $multilangData[$baselang] ?? '/'))
		{
			$response->getBody()->write(json_encode([
				'message' => Translations::translate('You do not have enough rights.'),
			]));

			return $response->withHeader('Content-Type', 'application/json')->withStatus(403);
		}

		# first check if the language folder exists in the content folder
		$baselangfolder = $this->checkBaseFolder($lang);
		if($baselangfolder !== true)
		{
			$response->getBody()->write(json_encode([
				'message' => Translations::translate('We could not create the base language folder.'),
				'error' => $baselangfolder
			]));

			return $response->withHeader('Content-Type', 'application/json')->withStatus(400);			
		}

		# first check if the target page already exists
		$targetInfo = $this->getSourceInfo($path, $lang);
		if($targetInfo)
		{
			$storage = new StorageWrapper($this->settings['storage']);

			# the existing target page must be within the folderaccess scope of the user (task 24)
			if(!$this->urlIsWithinFolderScope($request->getAttribute('c_username'), $path))
			{
				$response->getBody()->write(json_encode([
					'message' => Translations::translate('You do not have enough rights.'),
				]));

				return $response->withHeader('Content-Type', 'application/json')->withStatus(403);
			}

			# rewriting the meta of an existing page is an update, so check the update rights, too (task 24)
			if($targetInfo['extension'])
			{
				$targetPath = $targetInfo['pathWoE'] . '.yaml';
			}
			else
			{
				$targetPath = $targetInfo['pathWoE'] . DIRECTORY_SEPARATOR . 'index.yaml';
			}

			$targetMeta = $storage->getYaml('contentFolder', '', $targetPath);
			if(
				!$this->userroleIsAllowed($request->getAttribute('c_userrole'), 'content', 'update')
				AND !$this->userIsAllowed($request->getAttribute('c_username'), $targetMeta)
			)
			{
				$response->getBody()->write(json_encode([
					'message' => Translations::translate('You do not have enough rights.'),
				]));

				return $response->withHeader('Content-Type', 'application/json')->withStatus(403);
			}

			$this->updateMeta($storage, $targetPath, $pageid);
		}
		else
		{
			# page does not exist yet

			# the original page that should be translated
			$sourceInfo = $this->getSourceInfo($multilangData[$baselang]);

			if(!$sourceInfo)
			{
				$response->getBody()->write(json_encode([
					'message' => Translations::translate('We did not find the base page for this translation.'),
				]));

				return $response->withHeader('Content-Type', 'application/json')->withStatus(404);
			}

			# the target
			$segments = explode('/', trim($path, '/'));

			if(isset($segments[0]) && $segments[0] == $lang)
			{
				# maybe we do not need that ?
				unset($segments[0]);
			}

			# remove the slug
			$slug = array_pop($segments);

			# now get the parent page for the translated version
			$targetParentInfo = false;
			if(!empty($segments))
			{
				$parentUrl = implode('/', $segments);
				$parentUrl = '/' . $lang . '/' . $parentUrl;
				$targetParentInfo = $this->getSourceInfo($parentUrl, $lang);
				if(!$targetParentInfo)
				{
					$response->getBody()->write(json_encode([
						'message' => Translations::translate('There is no parent url ' . $parentUrl . ', please create the parent page first.'),
					]));

					return $response->withHeader('Content-Type', 'application/json')->withStatus(404);
				}
			}

			# check the folderaccess scope for the destination before the page is created (task 24)
			$destinationUrl = $targetParentInfo ? $parentUrl : '/' . $lang;
			if(!$this->urlIsWithinDestinationScope($request->getAttribute('c_username'), $destinationUrl))
			{
				$response->getBody()->write(json_encode([
					'message' => Translations::translate('You do not have enough rights.'),
				]));

				return $response->withHeader('Content-Type', 'application/json')->withStatus(403);
			}

			$result = $this->copyPage($sourceInfo, $targetParentInfo, $slug, $lang, $pageid);
			if($result !== true)
			{
				# do not write an index entry for a page that could not be created
				$response->getBody()->write(json_encode([
					'message' => Translations::translate('We could not create the translation page.'),
					'error' => $result
				]));

				return $response->withHeader('Content-Type', 'application/json')->withStatus(400);
			}
		}

		# update the multilangIndex
		$multilangIndex[$pageid][$lang] = $path;

		$multilang->storeMultilangIndex($multilangIndex);

		$multilangData 	= $multilang->getMultilangData($pageid, $multilangIndex);
        if($multilangData && isset($multilangData['parent']) && $multilangData['parent'])
        {
        	$multilangData['parent'] = $multilang->getMultilangData($multilangData['parent'], $multilangIndex);
        }

		# send the updated data to the frontend
		$response->getBody()->write(json_encode([
			'multilangData' 			=> $multilangData,
			'autotranslate'				=> $this->settings['autotranslate'] ?? false,
		]));

		return $response->withHeader('Content-Type', 'application/json');
	}

	public function deleteMultilang(Request $request, Response $response, $args)
	{
		$baselang 			= $this->settings['baseprojectid'] ?? false;
		$params 			= $request->getParsedBody();

		# validate input
		$validate			= new Validation();
		$validInput 		= $validate->multilangDelete($params);
		if($validInput !== true)
		{
			$errors 		= $validate->returnFirstValidationErrors($validInput);
			$response->getBody()->write(json_encode([
				'message' 	=> reset($errors),
				'errors' 	=> $errors
			]));

			return $response->withHeader('Content-Type', 'application/json')->withStatus(400);
		}

		$pageid				= $params['pageid'];
		$lang 				= $params['lang'];
		$url 				= $params['url'];

		# check if lang is defined in the project settings
		if($lang == $baselang OR !isset($this->settings['projectinstances'][$lang]))
		{
			$response->getBody()->write(json_encode([
				'message' => Translations::translate('language is not defined in the project settings'),
			]));

			return $response->withHeader('Content-Type', 'application/json')->withStatus(400);
		}

		$navigation = new Navigation(); 
		if(!$navigation->checkProjectSettings($this->settings) OR $this->settings['projects'] !== 'languages')
		{
			$response->getBody()->write(json_encode([
				'message' => Translations::translate('multilanguage is not activated'),
			]));

			return $response->withHeader('Content-Type', 'application/json')->withStatus(404);
		}

        $multilang 			= new Multilang();
		$multilangIndex 	= $multilang->getMultilangIndex();
        if(!$multilangIndex)
        {
        	# no index yet, so create a fresh one from the filesystem
        	$urlinfo 		= $this->c->get('urlinfo');
        	$multilangIndex = $multilang->createFreshIndex($this->settings, $urlinfo);
        	if(!$multilangIndex)
        	{
				$response->getBody()->write(json_encode([
					'message' => Translations::translate('could not create multilangindex'),
				]));

				return $response->withHeader('Content-Type', 'application/json')->withStatus(404);
        	}
        }

		$multilangData 	= $multilang->getMultilangData($pageid, $multilangIndex);
        if(!$multilangData)
        {
        	# the index might be outdated, so recreate it from the filesystem and retry once
        	$urlinfo 		= $this->c->get('urlinfo');
        	$multilangIndex = $multilang->createFreshIndex($this->settings, $urlinfo);
        	$multilangData 	= $multilang->getMultilangData($pageid, $multilangIndex);

        	if(!$multilangIndex)
        	{
				$response->getBody()->write(json_encode([
					'message' => Translations::translate('could not create multilangindex'),
				]));

				return $response->withHeader('Content-Type', 'application/json')->withStatus(404);
        	}

        	if(!$multilangData)
        	{
				$response->getBody()->write(json_encode([
					'message' => Translations::translate('We did not find the page id in the multilangindex'),
				]));

				return $response->withHeader('Content-Type', 'application/json')->withStatus(404);
        	}
        }

		# resolve the canonical translation url from the index; the supplied url must match it, otherwise
		# the authorization check and the mutation would target different resources (task 09)
		$actualUrl 			= $multilangData[$lang] ?? '';
		$targetUrl 			= (strpos($url, '/' . $lang . '/') === 0 OR $url === '/' . $lang) ? $url : '/' . $lang . $url;
		$actualTargetUrl 	= ($actualUrl AND (strpos($actualUrl, '/' . $lang . '/') === 0 OR $actualUrl === '/' . $lang)) ? $actualUrl : '/' . $lang . $actualUrl;

		if(!$actualUrl OR $targetUrl !== $actualTargetUrl)
		{
			$response->getBody()->write(json_encode([
				'message' => Translations::translate('You do not have enough rights.'),
			]));

			return $response->withHeader('Content-Type', 'application/json')->withStatus(403);
		}

		# check the folderaccess scope for source and the actual target before the shared index is written (task 24)
		if(
			!$this->urlIsWithinFolderScope($request->getAttribute('c_username'), $multilangData[$baselang] ?? '/')
			OR !$this->urlIsWithinFolderScope($request->getAttribute('c_username'), $actualTargetUrl)
		)
		{
			$response->getBody()->write(json_encode([
				'message' => Translations::translate('You do not have enough rights.'),
			]));

			return $response->withHeader('Content-Type', 'application/json')->withStatus(403);
		}

		# resolve the actual translation page and check the update rights before anything is written (task 24)
		# getSourceInfo expects the lang-prefixed url form used as key in the project navigation
		$storage 			= new StorageWrapper($this->settings['storage']);
		$targetInfo 		= $this->getSourceInfo($actualTargetUrl, $lang);
		$targetPath 		= false;

		if($targetInfo)
		{
			if($targetInfo['extension'])
			{
				$targetPath = $targetInfo['pathWoE'] . '.yaml';
			}
			else
			{
				$targetPath = $targetInfo['pathWoE'] . DIRECTORY_SEPARATOR . 'index.yaml';
			}

			# rewriting the meta of an existing page is an update, so check the update rights, too (task 24)
			$targetMeta = $storage->getYaml('contentFolder', '', $targetPath);
			if(
				!$this->userroleIsAllowed($request->getAttribute('c_userrole'), 'content', 'update')
				AND !$this->userIsAllowed($request->getAttribute('c_username'), $targetMeta)
			)
			{
				$response->getBody()->write(json_encode([
					'message' => Translations::translate('You do not have enough rights.'),
				]));

				return $response->withHeader('Content-Type', 'application/json')->withStatus(403);
			}
		}

		# update the multilangIndex
		$multilangIndex[$pageid][$lang] = '';

		$multilang->storeMultilangIndex($multilangIndex);

		# update meta of the actual translation page
		if($targetInfo AND $targetPath)
		{
			$this->updateMeta($storage, $targetPath, '');
		}

		$multilangData 	= $multilang->getMultilangData($pageid, $multilangIndex);
        if($multilangData && isset($multilangData['parent']) && $multilangData['parent'])
        {
        	$multilangData['parent'] = $multilang->getMultilangData($multilangData['parent'], $multilangIndex);
        }

		# send the updated data to the frontend
		$response->getBody()->write(json_encode([
			'multilangData' 			=> $multilangData,
			'message'					=> $targetInfo ? Translations::translate('Unlinked translation page') : Translations::translate('Translation page not found, index entry removed'),
		]));

		return $response->withHeader('Content-Type', 'application/json');        
	}

	private function checkBaseFolder($lang)
	{
		$lang = '_' . $lang . DIRECTORY_SEPARATOR;

		$storage = new StorageWrapper($this->settings['storage']);

		if(!$storage->checkFolder('contentFolder', $lang))
		{
			$result = $storage->createFolder('contentFolder', $lang);
			if(!$result)
			{
				return $storage->getError();
			}

			$result = $storage->copyFile('contentFolder', '', 'index.yaml', $lang . 'index.yaml');
			if(!$result)
			{
				return $storage->getError();
			}

			# rewrite the copied index.yaml with a unique pageid and link it to the base home page
			$basemeta 	= $storage->getYaml('contentFolder', '', 'index.yaml');
			$langmeta 	= $storage->getYaml('contentFolder', '', $lang . 'index.yaml');
			if($langmeta)
			{
				if(!isset($langmeta['meta']) OR !is_array($langmeta['meta']))
				{
					$langmeta['meta'] = [];
				}

				$langmeta['meta']['pageid'] = bin2hex(random_bytes(8));

				if($basemeta && isset($basemeta['meta']['pageid']) && $basemeta['meta']['pageid'])
				{
					$langmeta['meta']['translation_for'] = $basemeta['meta']['pageid'];
				}

				$storage->updateYaml('contentFolder', '', $lang . 'index.yaml', $langmeta);
			}

			if($storage->checkFile('contentFolder', '', 'index.txt'))
			{
				$result = $storage->copyFile('contentFolder', '', 'index.txt', $lang . 'index.txt');
			}
			elseif($storage->checkFile('contentFolder', '', 'index.md'))
			{
				$result = $storage->copyFile('contentFolder', '', 'index.md', $lang . 'index.txt');
			}

			if(!$result)
			{
				return $storage->getError();				
			}
		}

		return true;
	}

	private function copyPage($sourceInfo, $targetParentInfo, $slug, $lang, $pageid)
	{
		$sourcePath 		= $sourceInfo['path'];

		if($targetParentInfo && isset($targetParentInfo['path']))
		{
			# it has lang prefix already
			$parentPath 	= trim($targetParentInfo['path'], DIRECTORY_SEPARATOR);
			$targetPath 	= $parentPath . DIRECTORY_SEPARATOR . $sourceInfo['index'] . '-' . $slug;
		}
		else
		{
			# it has no lang prefix yet
			$targetPath 	= '_' . $lang . DIRECTORY_SEPARATOR . $sourceInfo['index'] . '-' . $slug;
		}

		$storage = new StorageWrapper($this->settings['storage']);

		# it is a file
		if($sourceInfo['extension'])
		{
			# copy yaml
			$result = $storage->copyFile(
				'contentFolder', 
				'', 
				$sourceInfo['pathWoE'] . '.yaml', 
				$targetPath . '.yaml'
			);

			if(!$result)
			{
				return $storage->getError();
			}

			$this->updateMeta($storage, $targetPath . '.yaml', $pageid);

			# copy content file always as txt (draft)
			$result = $storage->copyFile(
				'contentFolder', 
				'', 
				$sourceInfo['pathWoE'] . '.' . $sourceInfo['extension'], 
				$targetPath . '.txt'
			);

			if(!$result)
			{
				return $storage->getError();
			}
		}
		# it is a folder
		else
		{
			# create folder
			$result = $storage->createFolder('contentFolder', $targetPath);
			if(!$result)
			{
				return $storage->getError();
			}

			# copy yaml
			$result = $storage->copyFile(
				'contentFolder', 
				'', 
				$sourcePath . DIRECTORY_SEPARATOR . 'index.yaml', 
				$targetPath . DIRECTORY_SEPARATOR . 'index.yaml'
			);

			if(!$result)
			{
				return $storage->getError();
			}

			$this->updateMeta($storage, $targetPath . DIRECTORY_SEPARATOR . 'index.yaml', $pageid);

			# copy content file
			if($storage->checkFile('contentFolder', '', $sourcePath . DIRECTORY_SEPARATOR . 'index.txt'))
			{
				$result = $storage->copyFile(
					'contentFolder', 
					'', 
					$sourcePath . DIRECTORY_SEPARATOR . 'index.txt', 
					$targetPath . DIRECTORY_SEPARATOR . 'index.txt'
				);
			}
			elseif($storage->checkFile('contentFolder', '', $sourcePath . DIRECTORY_SEPARATOR . 'index.md'))
			{
				$result = $storage->copyFile(
					'contentFolder', 
					'', 
					$sourcePath . DIRECTORY_SEPARATOR . 'index.md', 
					$targetPath . DIRECTORY_SEPARATOR . 'index.txt');
			}

			if(!$result)
			{
				return $storage->getError();
     		}
		}

		# clear the navigation cache
		$navigation = new Navigation();
		$navigation->setProject($this->settings, $lang);
#		$naviFileName = $navigation->getNaviFileNameForPath($targetPathWithoutLang);
	    $navigation->clearNavigation();

		return true;		
	}

	private function updateMeta($storage, $path, $pageid)
	{
		$meta = $storage->getYaml('contentFolder', '', $path);
		
		if($meta)
		{
	        $meta['meta']['pageid'] = bin2hex(random_bytes(8));
			$meta['meta']['translation_for'] = $pageid;

			$storage->updateYaml('contentFolder', '', $path, $meta);
		}
	}

	private function getSourceInfo($url, $lang = false)
	{
		# load the extended navigation to quickly find the urls in sub functions
        $urlinfo     		= $this->c->get('urlinfo');
        $langattr       	= $this->settings['langattr'];
		$navigation 		= new Navigation();
		if($lang)
		{
			$navigation->setProject($this->settings, $lang);
		}

		$extended 			= $navigation->getFullExtendedNavigation($urlinfo, $langattr);

		if(!$extended)
		{
			return false;
		}

		$sourceInfo 		= $extended[$url] ?? false;
		if(!$sourceInfo)
		{
			return false;
		}
		$sourceInfo['index'] 		= $this->getIndexFromPath($sourceInfo['path']);
		$sourceInfo['extension']	= $this->getExtension($sourceInfo['path']);
		$sourceInfo['pathWoE']		= $sourceInfo['extension'] ? substr($sourceInfo['path'], 0, -(strlen($sourceInfo['extension']) + 1)) : $sourceInfo['path'];

		return $sourceInfo;
	}

	private function getIndexFromPath($path)
	{
		$parts = explode('/', $path);

		$lastSegment = end($parts);

		$index = strtok($lastSegment, '-');

		return $index;	
	}

	private function getExtension($path)
	{
	    $extension = pathinfo($path, PATHINFO_EXTENSION);

	    return $extension;
	}
}