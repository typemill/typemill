<?php

namespace Typemill\Controllers;

use DI\Container;
use Slim\Routing\RouteContext;
use Typemill\Models\User;
use Typemill\Models\Navigation;
use Typemill\Models\StorageWrapper;
use Typemill\Events\OnTwigLoaded;

abstract class Controller
{
	# holds the container
	protected $c;

	# holds the settings
	protected $settings;

	protected $routeParser;

	public function __construct(Container $container)
	{
		$this->c 			= $container;

		$this->settings 	= $container->get('settings');

		$this->routeParser 	= $container->get('routeParser');

		$this->c->get('dispatcher')->dispatch(new OnTwigLoaded(false), 'onTwigLoaded');		
	}

	protected function settingActive($setting)
	{
		if(isset($this->settings[$setting]) && $this->settings[$setting])
		{
			return true;
		}

		return false;
	}

	protected function hasChanged($input, $stored, $field)
	{
		if(isset($input[$field]) && isset($stored[$field]) && $input[$field] == $stored[$field])
		{
			return false;
		}
		if(!isset($input[$field]) && !isset($stored[$field]))
		{
			return false;
		}
		return true;
	}

	protected function getItem($navigation, $url, $urlinfo)
	{
		die('getItem in controller');

		$url 				= $this->removeEditorFromUrl($url);

		if($url == '/')
		{
			return $navigation->getHomepageItem($urlinfo['baseurl']);
		}

		else
		{
			$langattr 			= $this->settings['langattr'];

			# get the first level navigation
		    $firstLevel = $navigation->getExtendedNavigation($urlinfo, $langattr, '/');


			$extendedNavigation	= $navigation->getExtendedNavigation($urlinfo, $langattr);

			$pageinfo 			= $extendedNavigation[$url] ?? false;
			if(!$pageinfo)
			{
				# page not found
				return false;
		    }

			$keyPathArray 		= explode(".", $pageinfo['keyPath']);

		}

		$draftNavigation 	= $navigation->getFullDraftNavigation($urlinfo, $langattr);
		
		$item				= $navigation->getItemWithKeyPath($draftNavigation, $keyPathArray, $urlinfo['basepath']);

		return $item;
	}

/*
	protected function getFolderForItem($item)
	{
		if(count($item->keyPathArray) > 1)
		{
			$segments = explode('/', $item->path);

			return $segments[1];
		}

		# it is a base-item
		return '/';
	}
*/

	protected function getFolderForItem($item)
	{
		die('moved getFolderForItem from controller to navigation');
		$segments = explode('/', $item->path);

		# we always return base (parent) folder, so for base folder /myfolder the parent is '/'. Makes sure that base-level navigation in navigation cache is deleted
		if(isset($segments[2]))
		{
			return $segments[1];
		}

		return 'navi-draft';
	}

	protected function removeEditorFromUrl($url)
	{
		die('moved removeEditorFromUrl from controller to navigation');

		$url = trim($url, '/');

		$url = str_replace('tm/content/visual', '', $url);
		$url = str_replace('tm/content/raw', '', $url);

		$url = trim($url, '/');

		return '/' . $url;
	}

	protected function addDatasets(array $formDefinitions)
	{		
		foreach($formDefinitions as $fieldname => $field)
		{
			if(isset($field['type']) && $field['type'] == 'fieldset')
			{
				$formDefinitions[$fieldname]['fields'] = $this->addDatasets($field['fields']);
			}

			if(isset($field['type']) && ($field['type'] == 'select' ) )
			{
				# always add empty string as first option in selectboxes.
				$options = ['' => ''];
				
				if(isset($field['options']) && is_array($field['options']))
				{
				 	if ($this->has_sequential_numeric_keys($field['options']))
				 	{
				        $options = array_merge($options, $field['options']);
				    }
				    else
				    {
				        $options = $options + $field['options'];
				    }					
				}

				if(isset($field['dataset']) && ($field['dataset'] == 'userroles' ))
				{
					foreach($this->c->get('acl')->getRoles() as $userrole)
					{
						$options[$userrole] = $userrole;
					}
				}

				$formDefinitions[$fieldname]['options'] = $options;
			}
		}

		return $formDefinitions;
	}

	# Function to check if an array has sequential numeric keys starting from 0
	protected function has_sequential_numeric_keys($array)
	{
	    $keys = array_keys($array);
	    return $keys === range(0, count($keys) - 1);
	}

	protected function userroleIsAllowed($userrole, $resource, $action)
	{
		$acl = $this->c->get('acl');

		if($acl->isAllowed($userrole, $resource, $action))
		{
			return true;
		}

		return false;
	}

	protected function userIsAllowed($username, $pagemeta)
	{
		if(
			isset($pagemeta['meta']['owner']) && 
			$pagemeta['meta']['owner'] && 
			$pagemeta['meta']['owner'] !== '' 
		)
		{
			$allowedusers = array_map('trim', explode(",", $pagemeta['meta']['owner']));
			if(
				in_array($username, $allowedusers)
			)
			{
				return true;
			}
		}

		return false;
	}

	# returns the folderaccess restriction of a user (comma separated folder list) or false if the user is unrestricted
	protected function getFolderAccess($username)
	{
		# public plugin api routes can reach controllers without an authenticated user (task 11)
		if(!$username OR !is_string($username))
		{
			return false;
		}

		$userModel 		= new User();
		$user 			= $userModel->setUser($username);

		if($user && $user->getValue('folderaccess'))
		{
			return $user->getValue('folderaccess');
		}

		return false;
	}

	# folderaccess scope gate for existing pages: the home page is always allowed, same as in the web editor
	protected function urlIsWithinFolderScope($username, $url)
	{
		$folderaccess 	= $this->getFolderAccess($username);

		if(!$folderaccess)
		{
			return true;
		}

		$navigation 	= new Navigation();

		return $navigation->checkFolderAccess($url, $folderaccess);
	}

	# folderaccess scope gate for create and move destinations: the root folder is never allowed for restricted users
	protected function urlIsWithinDestinationScope($username, $destinationUrl)
	{
		$folderaccess 	= $this->getFolderAccess($username);

		if(!$folderaccess)
		{
			return true;
		}

		$navigation 	= new Navigation();

		return $navigation->checkFolderAccessForDestination($destinationUrl, $folderaccess);
	}

	# used for public api endpoints (apiGlobals)
	protected function contentIsAllowed($username, $userrole, $pagemeta)
	{
		$allowedrole = !empty($pagemeta['meta']['allowedrole']) ? $pagemeta['meta']['allowedrole'] : null;		
		$alloweduser = !empty($pagemeta['meta']['alloweduser']) ? $pagemeta['meta']['alloweduser'] : null;		

		if($alloweduser)
		{
			$allowedusers = array_map('trim', explode(",", $alloweduser));
			if(
				in_array($username, $allowedusers)
			)
			{
				return true;
			}
			return false;
		}

		if($allowedrole)
		{
			# administrator may read every page (same exception as in ControllerWebFrontend::checkRestrictions)
			if(
				$userrole === 'administrator'
				|| $userrole === $allowedrole
				|| $this->c->get('acl')->inheritsRole($userrole, $allowedrole)
			)
			{
				return true;
			}

			return false;
		}

		return true;
	}

	# used for public api endpoints (apiGlobals)
	# decides whether a public api consumer may access a single page/item, including the folderaccess scope.
	# returns an array with 'allowed' (bool) and 'reason' ('content_read', 'owner', 'content_allowed', 'unpublished', 'restricted')
	protected function publicApiIsAllowed($username, $userrole, $item, $pagemeta)
	{
		# folderaccess: a user restricted to certain folders may only read pages within that scope, like in the web editor (task 11)
		if(!$this->urlIsWithinFolderScope($username, $item->urlRelWoF ?? '/'))
		{
			return ['allowed' => false, 'reason' => 'restricted'];
		}

		# page-level restrictions apply to every role when pageaccess is enabled,
		# including roles with content:read (parity with ControllerWebFrontend::checkRestrictions,
		# which has no content:read shortcut). This must run before the content:read
		# early return below, otherwise the checks are unreachable for author and above.
		if(isset($this->settings['pageaccess']) && $this->settings['pageaccess'])
		{
			# if restricted pages are hidden from the live navigation, a page inside a
			# restricted folder must also be blocked here: check the item and all
			# ancestor folders for their own restriction flags (no inheritance, each
			# restriction along the path must be satisfied). Same gate as the frontend.
			if(
				isset($this->settings['hiderestrictedpageslive']) && $this->settings['hiderestrictedpageslive']
				&& isset($item->keyPathArray)
			)
			{
				$navigation 		= new Navigation();
				$navigation->setProject($this->settings, $item->urlRelWoF ?? '/', false);

				$draftNavigation 	= $navigation->getFullDraftNavigation($this->c->get('urlinfo'), $this->settings['langattr']);

				if($draftNavigation)
				{
					# the breadcrumb contains all ancestors and the item itself
					$breadcrumb 	= $navigation->getBreadcrumb($draftNavigation, $item->keyPathArray);
					$contextItems 	= $breadcrumb ? $breadcrumb : [$item];

					foreach($contextItems as $contextItem)
					{
						$contextMeta = ['meta' => [
							'allowedrole' 	=> $contextItem->allowedrole ?? null,
							'alloweduser' 	=> $contextItem->alloweduser ?? null,
						]];

						if(!$this->contentIsAllowed($username, $userrole, $contextMeta))
						{
							return ['allowed' => false, 'reason' => 'restricted'];
						}
					}
				}
			}

			if(!$this->contentIsAllowed($username, $userrole, $pagemeta))
			{
				return ['allowed' => false, 'reason' => 'restricted'];
			}
		}

		if($this->userroleIsAllowed($userrole, 'content', 'read'))
		{
			return ['allowed' => true, 'reason' => 'content_read'];
		}

		if(isset($item->status) && $item->status == 'unpublished')
		{
			if(
				$this->userroleIsAllowed($userrole, 'mycontent', 'read') &&
				$this->userIsAllowed($username, $pagemeta)
			)
			{
				return ['allowed' => true, 'reason' => 'owner'];
			}

			return ['allowed' => false, 'reason' => 'unpublished'];
		}

		if($this->contentIsAllowed($username, $userrole, $pagemeta))
		{
			return ['allowed' => true, 'reason' => 'content_allowed'];
		}

		return ['allowed' => false, 'reason' => 'restricted'];
	}


	# used to protect api access, can we do it with middleware?
	protected function validateRights($userrole, $resource, $action)
	{
		# check ownership. THIS WILL FAIL ANYWAY!!!
		# MAYBE WE SHOUD ADD THIS CHECK INTO MIDDLEWARE, TOO ?

		$acl = $this->c->get('acl');

		if($acl->isAllowed($userrole, $resource, $action))
		{
			return true;
		}

		die("PLEASE UPDATE THE METHOD validateRights in controller.php");

		$writeMeta = new writeMeta();
		$pagemeta = $writeMeta->getPageMeta($this->settings, $this->item);

		if(
			isset($pagemeta['meta']['owner']) && 
			$pagemeta['meta']['owner'] && 
			$pagemeta['meta']['owner'] !== '' 
		)
		{
			$allowedusers = array_map('trim', explode(",", $pagemeta['meta']['owner']));
			if(
				isset($_SESSION['user']) && 
				in_array($_SESSION['user'], $allowedusers)
			)
			{
				return true;
			}
		}

		return false;
	}
}