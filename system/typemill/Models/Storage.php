<?php

namespace Typemill\Models;

use Typemill\Static\Helpers;
use Typemill\Static\Slug;
use Typemill\Static\Translations;

class Storage
{
	public $error 					= false;

	private $basepath 				= false;

	protected $tmpFolder 			= false;

	protected $originalFolder 		= false;

	protected $liveFolder 			= false;

	protected $thumbsFolder 		= false;

	protected $customFolder 		= false;

	protected $fileFolder 			= false;

	protected $contentFolder 		= false;

	protected $dataFolder 			= false;

	protected $cacheFolder 			= false;

	protected $settingsFolder 		= false;

	protected $themesFolder 		= false;

	protected $pluginsFolder 		= false;

	protected $translationFolder 	= false;

	protected $systemSettings 		= false;

	protected $isReadable 			= [];

	protected $isWritable 			= [];
 
	public function __construct()
	{
		$this->basepath 			= getcwd() . DIRECTORY_SEPARATOR;

		$this->tmpFolder 			= $this->basepath . 'media' . DIRECTORY_SEPARATOR . 'tmp' . DIRECTORY_SEPARATOR;

		$this->originalFolder 		= $this->basepath . 'media' . DIRECTORY_SEPARATOR . 'original' . DIRECTORY_SEPARATOR;

		$this->liveFolder  			= $this->basepath . 'media' . DIRECTORY_SEPARATOR . 'live' . DIRECTORY_SEPARATOR;

		$this->thumbsFolder			= $this->basepath . 'media' . DIRECTORY_SEPARATOR . 'thumbs' . DIRECTORY_SEPARATOR;

		$this->customFolder			= $this->basepath . 'media' . DIRECTORY_SEPARATOR . 'custom' . DIRECTORY_SEPARATOR;

		$this->fileFolder 			= $this->basepath . 'media' . DIRECTORY_SEPARATOR . 'files' . DIRECTORY_SEPARATOR;
	
		$this->contentFolder 		= $this->basepath . 'content';

		$this->dataFolder  			= $this->basepath . 'data';

		$this->cacheFolder 			= $this->basepath . 'cache';

		$this->settingsFolder 		= $this->basepath . 'settings';

		$this->pluginsFolder 		= $this->basepath . 'plugins';

		$this->themesFolder 		= $this->basepath . 'themes';

		$this->translationFolder 	= $this->basepath . 'system' .  DIRECTORY_SEPARATOR . 'typemill' . DIRECTORY_SEPARATOR . 'author' . DIRECTORY_SEPARATOR . 'translations' . DIRECTORY_SEPARATOR;
	
		$this->systemSettings 		= $this->basepath . 'system' .  DIRECTORY_SEPARATOR . 'typemill' .  DIRECTORY_SEPARATOR . 'settings';
	
		$this->isWritable 			= [
										'tmpFolder' 		=> true, 
										'originalFolder'	=> true, 
										'liveFolder'		=> true, 
										'thumbsFolder'		=> true, 
										'customFolder'		=> true, 
										'fileFolder'		=> true, 
										'contentFolder' 	=> true,
										'dataFolder'		=> true, 
										'cacheFolder' 		=> true, 
										'settingsFolder'	=> true
									];
	}

	public function getError()
	{
		return $this->error;
	}

	private function validatePath($folderpath, $filename)
	{
		$base = realpath($folderpath);
		if ($base === false) {
			$this->error = Translations::translate('Could not resolve base path');
			return false;
		}
		$base = rtrim($base, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR;

		$target = $folderpath . $filename;

		$resolved = realpath($target);
		if ($resolved === false) {
			$resolved = realpath(dirname($target));
		}
		if ($resolved === false) {
			$this->error = Translations::translate('Access denied');
			return false;
		}

		$resolved = rtrim($resolved, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR;
		if (!str_starts_with($resolved, $base)) {
			$this->error = Translations::translate('Access denied');
			return false;
		}

		return $target;
	}

	public function getFolderPath($location, $folder = NULL)
	{
		if(isset($this->$location))
		{
			$path = rtrim($this->$location, DIRECTORY_SEPARATOR);
			$path .= DIRECTORY_SEPARATOR;

			# check if folder is no hack like "../"
			if($folder && $folder != '' && preg_match('/^(?:[\/\\a-z0-9_-]|\.(?!\.))+$/iD', $folder))
			{
				$folder = trim($folder, DIRECTORY_SEPARATOR);
				$path .= $folder . DIRECTORY_SEPARATOR; 
			}

			return $path;
		}

		$this->error = Translations::translate('We could not find a folderPath for') . ' ' . $location;
		
		return false;
	}

	public function checkFolder($location, $folder = NULL)
	{
		$folderpath = $this->getFolderPath($location, $folder);

		if(!is_dir($folderpath) OR !is_writable($folderpath))
		{
			$this->error = $folderpath . ' ' . Translations::translate('does not exist or is not writable') . '.';

			return false;
		}

		return true;
	}

	public function createFolder($location, $folder)
	{
		$folderpath = $this->getFolderPath($location, $folder);

		if(is_dir($folderpath))
		{
			return true;
		}

		if(!mkdir($folderpath, 0755, true))
		{
			$this->error = Translations::translate('Could not create folder') . ' ' . $folderpath;

			return false;
		}

		return true;
	}

	public function deleteFolder($location, $folder, $filename)
	{
		if(!isset($this->isWritable[$location]))
		{
			$this->error = Translations::translate('It is not allowed to write into') . ' ' . $location;

			return false;
		}

		$folderpath = $this->getFolderPath($location, $folder);
		if(!$folderpath)
		{
			return false;
		}

		$validPath = $this->validatePath($folderpath, $filename);
		if(!$validPath)
		{
			return false;
		}

		if(is_dir($validPath))
		{
			if(rmdir($validPath))
			{
				return true;
			}

			$this->error = Translations::translate('We found the folder but could not delete') . ' ' . $validPath;

			return false;
		}
		
		$this->error = $validPath . ' ' .Translations::translate('is not a folder') . '.';

		return false;
	}

	public function deleteContentFolder($filepath)
	{
		$folderpath = $this->getFolderPath('contentFolder');
		if(!$folderpath)
		{
			return false;
		}

		$validPath = $this->validatePath($folderpath, $filepath);
		if(!$validPath)
		{
			return false;
		}

		if(is_dir($validPath))
		{
			if(rmdir($validPath))
			{
				return true;
			}

			$this->error = Translations::translate('We found the folder but could not delete it') . ' ' . $validPath;

			return false;
		}

		return true;
	}

	public function deleteContentFolderRecursive($folderpath, $dataFolder = NULL)
	{
		$folderdir = $this->getFolderPath('contentFolder');
		if($dataFolder)
		{
			$folderdir = $this->getFolderPath('dataFolder');
		}

		if(!$folderdir)
		{
			return false;
		}

		$validPath = $this->validatePath($folderdir, $folderpath);
		if(!$validPath)
		{
			return false;
		}

		if(!is_dir($validPath))
		{
			$this->error = $folderpath . ' ' . Translations::translate('is not a directory');
			return false;
		}

		$filelist = array_diff(scandir($validPath), array('..', '.'));
		if(!empty($filelist))
		{
			foreach($filelist as $filepath)
			{
				$fullfilepath = $validPath . DIRECTORY_SEPARATOR . $filepath;
				if(is_dir($fullfilepath))
				{
					$this->deleteContentFolderRecursive($folderpath . DIRECTORY_SEPARATOR . $filepath, $dataFolder);
				}
				else
				{
					if(!unlink($fullfilepath))
					{
						$this->error = Translations::translate('Could not delete file') . ' ' . $fullfilepath;

						return false;
					}
				}
			}
		}

		if(!rmdir($validPath))
		{
			$this->error = Translations::translate('Could not delete folder') . ' ' . $folderpath;
			
			return false;
		}
		
		return true;
	}

	public function checkFile($location, $folder, $filename)
	{
		$folderpath = $this->getFolderPath($location, $folder);

		if(!$folderpath)
		{
			return false;
		}

		$validPath = $this->validatePath($folderpath, $filename);
		if(!$validPath)
		{
			return false;
		}

		if(!file_exists($validPath))
		{
			$this->error = $validPath . ' ' . Translations::translate('does not exist');

			return false;
		}

		return true;
	}

	public function getFile($location, $folder, $filename, $method = NULL)
	{
		$folderpath = $this->getFolderPath($location, $folder);
		if(!$folderpath)
		{
			return false;
		}

		$validPath = $this->validatePath($folderpath, $filename);
		if(!$validPath || !file_exists($validPath))
		{
			return false;
		}

		$fileContent = file_get_contents($validPath);

		# use unserialise or json_decode
		if($method && is_callable($method))
		{
			$fileContent = $method($fileContent);
		}

		return $fileContent;
	}

	public function getFileTime($location, $folder, $filename)
	{
		$folderpath = $this->getFolderPath($location, $folder);

		if(!$folderpath)
		{
			return false;
		}

		$validPath = $this->validatePath($folderpath, $filename);
		if(!$validPath)
		{
			return false;
		}

		if(!file_exists($validPath))
		{
			$this->error = $validPath . ' ' . Translations::translate('does not exist');

			return false;
		}

		return date("Y-m-d", filemtime($validPath));
	}

	public function writeFile($location, $folder, $filename, $data, $method = NULL)
	{
		if(!isset($this->isWritable[$location]))
		{
			$this->error = Translations::translate('It is not allowed to write into') . ' ' . $location;

			return false;
		}

		# CLEAN EVERYTHING UP FUNCTION
		$folder 	= trim($folder, DIRECTORY_SEPARATOR);
		$folder 	= ($folder == '') ? '' : $folder . DIRECTORY_SEPARATOR;
		$filename 	= trim($filename, DIRECTORY_SEPARATOR);

		if(!$this->checkFolder($location, $folder))
		{
			if(!$this->createFolder($location, $folder))
			{
				return false;
			}
		}

		$folderpath = $this->getFolderPath($location, $folder);
		if(!$folderpath)
		{
			return false;
		}

		$validPath = $this->validatePath($folderpath, $filename);
		if(!$validPath)
		{
			return false;
		}

		$openfile = @fopen($validPath, "w");
		if(!$openfile)
		{
			$this->error = Translations::translate('Could not open and read the file') . ' ' . $validPath;

			return false;
		}

		# serialize, json_decode
		if($method && is_callable($method))
		{
			$data = $method($data);
		}

		$writefile = fwrite($openfile, $data);
		if($writefile === false)
		{
			$this->error = Translations::translate('Could not write to the file') . ' ' . $validPath;

			return false;
		}

		fclose($openfile);

		return true;
	}

	public function renameFile($location, $folder, $oldname, $newname)
	{
		if(!isset($this->isWritable[$location]))
		{
			$this->error = Translations::translate('It is not allowed to write into') . ' ' . $location;

			return false;
		}

		$folder = trim($folder, DIRECTORY_SEPARATOR);

		$folderpath = $this->getFolderPath($location);
		if(!$folderpath)
		{
			return false;
		}

		$relativeFolder = ($folder == '') ? '' : $folder . DIRECTORY_SEPARATOR;
		$oldFilePath = $folderpath . $relativeFolder . $oldname;
		$newFilePath = $folderpath . $relativeFolder . $newname;

		$validOldPath = $this->validatePath($folderpath, $relativeFolder . $oldname);
		$validNewPath = $this->validatePath($folderpath, $relativeFolder . $newname);
		if(!$validOldPath || !$validNewPath)
		{
			return false;
		}

		if($validOldPath != $validNewPath)
		{
			if(!file_exists($validOldPath))
			{
				return false;
			}

			if(!rename($validOldPath, $validNewPath))
			{
				return false;
			}
		}
		
		return true;
	}

	public function copyFile($location, $folder, $oldname, $newname)
	{
	    if (!isset($this->isWritable[$location])) {
	        $this->error = Translations::translate('It is not allowed to write into') . ' ' . $location;
	        return false;
	    }

	    # normalize
		$oldname = trim($oldname, DIRECTORY_SEPARATOR);
		$newname = trim($newname, DIRECTORY_SEPARATOR);
	    if($folder && $folder != '')
	    {
		    $folder = trim($folder, DIRECTORY_SEPARATOR);
		    $folder = $folder . DIRECTORY_SEPARATOR;
	    }

	    $folderpath = $this->getFolderPath($location);
	    if(!$folderpath)
	    {
		    return false;
	    }

	    $oldFilePath = $folderpath . $folder . $oldname;
	    $newFilePath = $folderpath . $folder . $newname;

	    $validOldPath = $this->validatePath($folderpath, $folder . $oldname);
	    $validNewPath = $this->validatePath($folderpath, $folder . $newname);
	    if (!$validOldPath || !$validNewPath) {
	        return false;
	    }

	    if ($validOldPath !== $validNewPath) {
	        if (!file_exists($validOldPath)) {
	            return false;
	        }

	        if (!copy($validOldPath, $validNewPath)) {
	            return false;
	        }
	    }

	    return true;
	}

	public function deleteFile($location, $folder, $filename)
	{
		if(!isset($this->isWritable[$location]))
		{
			$this->error = Translations::translate('It is not allowed to write into') . ' ' . $location;

			return false;
		}

		if($this->checkFile($location, $folder, $filename))
		{
			$folderpath = $this->getFolderPath($location);
			if(!$folderpath)
			{
				return false;
			}

			$relativeFolder = ($folder == '') ? '' : trim($folder, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR;
			$validPath = $this->validatePath($folderpath, $relativeFolder . $filename);
			if(!$validPath)
			{
				return false;
			}

			if(is_dir($validPath))
			{
				$this->error = Translations::translate('DeleteFile can only delete files, but the path is a folder: ') . ' ' . $validPath;

				return false;				
			}
	
			if(unlink($validPath))
			{
				return true;
			}

			$this->error = Translations::translate('We found the file but could not delete') . ' ' . $validPath;

			return false;
		}

		$this->error = Translations::translate('We did not find a file with that name');
		
		# we do not want to stop delete operation just because a file was not there, so return a message and true.
		return true;
	}

	# used to sort the navigation / files 
	public function moveContentFile($item, $folderPath, $index, $date = null)
	{
		$filetypes			= array('md', 'txt', 'yaml');
		
		# set new order as string
		$newOrder			= Slug::getOrderPrefix($index);

		$newPath 			= $this->contentFolder . $folderPath . DIRECTORY_SEPARATOR . $newOrder . '-' . $item->slug;

		if($item->elementType == 'folder')
		{
			$oldPath = $this->contentFolder . $item->path;

			if(is_dir($oldPath))
			{
				if(@rename($oldPath, $newPath))
				{
					return true;
				}
				return false;
			}
		}
		
		# create old path but without filetype
		$oldPath		= substr($item->path, 0, strpos($item->path, "."));
		$oldPath		= $this->contentFolder . $oldPath;

		$result 		= true;
		
		foreach($filetypes as $filetype)
		{
			$oldFilePath = $oldPath . '.' . $filetype;
			$newFilePath = $newPath . '.' . $filetype;
			
			#check if file with filetype exists and rename
			if($oldFilePath != $newFilePath && file_exists($oldFilePath))
			{
				if(@rename($oldFilePath, $newFilePath))
				{
					$result = $result;
				}
				else
				{
					$result = false;
				}
			}
		}

		return $result;
	}

	public function getYaml($location, $folder, $filename)
	{
		$yaml = $this->getFile($location, $folder, $filename);
		
		if($yaml)
		{
			return \Symfony\Component\Yaml\Yaml::parse($yaml);
		}

		return false;
	}

	public function updateYaml($location, $folder, $filename, $contentArray)
	{
		if(!isset($this->isWritable[$location]))
		{
			$this->error = Translations::translate('It is not allowed to write into') . ' ' . $location;

			return false;
		}

		$yaml = \Symfony\Component\Yaml\Yaml::dump($contentArray,6);
		if($this->writeFile($location, $folder, $filename, $yaml))
		{
			return true;
		}

		return false;
	}

	######################
	## 	  Timeout 		##
	######################

	public function timeoutIsOver($name, $timespan)
	{
		$location 	= 'cacheFolder';
		$folder 	= '';
		$filename 	= 'timer.yaml';

		if(!$this->checkFolder('cacheFolder'))
		{
			return false;
		}

		// Get current timers from the YAML file, if it exists
		$currentTime 	= time();
		$timeThreshold 	= $currentTime - $timespan;
		$timers 		= $this->getYaml($location, $folder, $filename) ?: [];

		# Check if the name exists and if the timestamp is older than the current time minus the timespan
		if (!isset($timers[$name]) || !is_numeric($timers[$name]) || $timers[$name] <= $timeThreshold)
		{
			# If the name doesn't exist or the timestamp is older, update the timer
			$timers[$name] = $currentTime;

			# prune entries expired beyond any throttle window (24h), so the file cannot grow
			# without bound when keys are attacker-controlled (e.g. one entry per client IP)
			$pruneThreshold = $currentTime - 86400;
			foreach($timers as $timerName => $timerValue)
			{
				if(is_numeric($timerValue) && $timerValue <= $pruneThreshold)
				{
					unset($timers[$timerName]);
				}
			}

			# cap the number of entries and drop the oldest ones (distributed-IP flood guard)
			if(count($timers) > 10000)
			{
				asort($timers);
				$timers = array_slice($timers, -10000, null, true);
			}

			# Update the YAML file with the new or updated timer
			$this->updateYaml($location, $folder, $filename, $timers);

			if($this->error)
			{
				return false;
			}

			return true;
		}

		# If the name exists and the timestamp is not older, return false
		return false;
	}


	##################
	## 	  IMAGES 	##
	##################

	public function createUniqueImageName($filename, $extension)
	{
		$defaultfilename = $filename;
	
		$suffix = 1;

		while(file_exists($this->originalFolder . $filename . '.' . $extension))
		{
			$filename = $defaultfilename . '-' . $suffix;
			$suffix++;
		}

		return $filename;
	}

	/**
	 * Checks if a name contains glob metacharacters. Such names must never
	 * be interpolated into glob() patterns (same guard as in
	 * deleteFileWithName()).
	 *
	 * @param string $name The name to check.
	 * @return bool True if the name contains glob metacharacters.
	 */
	private function hasGlobMetacharacters($name)
	{
		return strpbrk($name, '*?[]{}') !== false;
	}

	public function publishImage($name, $noresize = false)
	{
		$pathinfo = pathinfo($name);
		if(!$pathinfo)
		{
			$this->error = Translations::translate('Could not read pathinfo') . '.';

			return false;
		}

		$extension 	= isset($pathinfo['extension']) ? strtolower($pathinfo['extension']) : false;
		$imagename 	= isset($pathinfo['filename']) ? $pathinfo['filename'] : false;

		if(!$extension OR !$imagename)
		{
			$this->error = Translations::translate('Extension or name for image is missing') . '.';
			return false;
		}

		if($this->hasGlobMetacharacters($imagename) OR $this->hasGlobMetacharacters($extension))
		{
			$this->error = Translations::translate('The image name contains invalid characters') . '.';
			return false;
		}

		$imagesInTmp = glob($this->tmpFolder . "*$imagename.*");
		if(empty($imagesInTmp) OR !$imagesInTmp)
		{
			$this->error = Translations::translate('We did not find the image in the tmp-folder or could not read it') . '.';
			return false;
		}

		# case: image is not published yet and in tmp
		foreach( $imagesInTmp as $imagepath)
		{
			# defense in depth: only move files that actually carry the requested name
			if(stripos(basename($imagepath), $imagename . '.') === false)
			{
				continue;
			}

			$tmpimagename 		= explode("+", basename($imagepath));
			$destinationfolder	= strtolower($tmpimagename[0]);
			$filename 			= $tmpimagename[1];

			switch($destinationfolder)
			{
				case 'original':

					$result = rename($imagepath, $this->originalFolder . $filename);
				
					if($noresize)
					{
						$result = copy($this->originalFolder . $filename, $this->liveFolder . $filename);
						$extension = pathinfo($this->originalFolder . $filename, PATHINFO_EXTENSION);
					}
				
					if(!$result)
					{
						$this->error = Translations::translate('We could not store the original image') . '.';
					}
				
					break;
				case 'live':
					if($noresize)
					{
						break;
					}
					if(!rename($imagepath, $this->liveFolder . $filename))
					{
						$this->error = Translations::translate('We could not store the live image to the live folder');
					}
					break;
				case 'thumbs':
					if(!rename($imagepath, $this->thumbsFolder . $filename))
					{
						$this->error = Translations::translate('We could not store the thumb to the thumb folder');
					}
					break;
			}
		}

		if(!$this->error)
		{
			# return true;
			return 'media/live/' . $imagename . '.' . $extension;
		}

		return false;
	}

	# check if an image exists in the live folder or in the original folder independent from extension
	public function checkImage($imagepath)
	{
		$original 	= stripos($imagepath, '/original/');
		$live 		= stripos($imagepath, '/live/');

		$pathinfo = pathinfo($imagepath);
		if(!$pathinfo)
		{
			$this->error = Translations::translate('Could not read pathinfo');

			return false;
		}

		$extension 	= isset($pathinfo['extension']) ? strtolower($pathinfo['extension']) : false;
		$imagename 	= isset($pathinfo['filename']) ? $pathinfo['filename'] : false;
		$newpath 	= false;

		if($this->hasGlobMetacharacters((string) $imagename) OR $this->hasGlobMetacharacters((string) $extension))
		{
			$this->error = Translations::translate('The image name contains invalid characters') . '.';

			return false;
		}

		if($original)
		{
			$image 	= glob($this->originalFolder . "$imagename.*");
			if(isset($image[0]))
			{
				$newpath = 'media/original/' . basename($image[0]);
			}
		}
		elseif($live)
		{
			$image 	= glob($this->liveFolder . "$imagename.*");
			if(isset($image[0]))
			{
				$newpath = 'media/live/' . basename($image[0]);
			}
		}

		return $newpath;

	}

	public function getImageList()
	{
		$imagelist		= [];

		if(is_dir($this->thumbsFolder))
		{
			$thumbs 		= array_diff(scandir($this->thumbsFolder), array('..', '.'));

			foreach ($thumbs as $key => $name)
			{
				$imagelist[] = [
					'name' 		=> $name,
					'timestamp'	=> filemtime($this->thumbsFolder . $name),
					'src_thumb'	=> 'media/thumbs/' . $name,
					'src_live'	=> 'media/live/' . $name,
				];
			}
			
			$imagelist = Helpers::array_sort($imagelist, 'timestamp', SORT_DESC);
		}

		return $imagelist;
	}

	# get details from existing image for media library
	public function getImageDetails($name)
	{		
		$name = basename($name);

		if (!in_array($name, array(".","..")) && file_exists($this->liveFolder . $name))
		{
			$imageinfo 		= getimagesize($this->liveFolder . $name);

			if(!$imageinfo && pathinfo($this->liveFolder . $name, PATHINFO_EXTENSION) == 'svg')
			{
				$imagedetails = [
					'name' 			=> $name,
					'timestamp'		=> filemtime($this->liveFolder . $name),
					'bytes' 		=> filesize($this->liveFolder . $name),
					'width'			=> '---',
					'height'		=> '---',
					'type'			=> 'svg',
					'src_thumb'		=> 'media/thumbs/' . $name,
					'src_live'		=> 'media/live/' . $name,
					'src_original'	=> 'media/original/' . $name,
				];
			}
			else
			{
				$imagedetails = [
					'name' 			=> $name,
					'timestamp'		=> filemtime($this->liveFolder . $name),
					'bytes' 		=> filesize($this->liveFolder . $name),
					'width'			=> $imageinfo[0],
					'height'		=> $imageinfo[1],
					'type'			=> $imageinfo['mime'],
					'src_thumb'		=> 'media/thumbs/' . $name,
					'src_live'		=> 'media/live/' . $name,
					'src_original'	=> 'media/original/' . $name,
				];
			}

			return $imagedetails;
		}

		return false;
	}

# COPIED FROM EBOOK PLUGIN, find a ssolution 
	private function getOriginalImage($basepath, $imageMD)
	{
		/* REWRITE THIS: if original is requrested and not present, rewrite it to webp */
	    $tryExtensions = ['webp', 'png', 'jpg', 'jpeg', 'gif'];

	    # Extract image URL from markdown
	    if (preg_match('/!\[.*?\]\((media\/live\/(.*?))\)/', $imageMD, $matches))
	    {
	        $origRelativePath = $matches[1]; // media/live/ps-1.webp
	        $filename = $matches[2]; // ps-1.webp

	        # Generate the original folder path
	        $originalFolder = 'media/original/';
	        $originalBasePath = $basepath . '/' . $originalFolder . pathinfo($filename, PATHINFO_FILENAME);

	        # Check if the image exists in 'media/original/' with any extension
	        foreach ($tryExtensions as $ext)
	        {
	            $newFile = $originalBasePath . '.' . $ext;
	            if (file_exists($newFile))
	            {
	                # Replace 'media/live/' with 'media/original/' and use the correct extension
	                $newRelativePath = preg_replace('/media\/live\//', $originalFolder, $origRelativePath);
	                $newRelativePath = preg_replace('/\.\w+$/', '.' . $ext, $newRelativePath);
	                return str_replace($origRelativePath, $newRelativePath, $imageMD);
	            }
	        }
	    }

	    # Return the original markdown if no match found
	    return $imageMD;
	}

	public function storeCustomImage($image, $extension, $imageName)
	{
		switch($extension)
		{
			case "png":
				$storedImage = imagepng( $image, $this->customFolder . $imageName . '.png', 9 );
				break;
			case "gif":
				$storedImage = imagegif( $image, $this->customFolder . $imageName . '.gif' );
				break;
			case "webp":
				$storedImage = imagewebp( $image, $this->customFolder . $imageName . '.webp', 80);
				break;
			case "jpg":
			case "jpeg":
				$storedImage = imagejpeg( $image, $this->customFolder . $imageName . '.' . $extension, 80);
				break;
			default:
				$storedImage = false;
		}

		if(!$storedImage)
		{
			$this->error = Translations::translate('Could not store the custom size of') . ' ' . $imageName;

			return false;
		}

		return true;
	}

	public function deleteImage($name)
	{
		# validate name
		$name = basename($name);

		if($this->isReservedMediaName($name))
		{
			$this->error = Translations::translate('You do not have enough rights.');

			return false;
		}

		if($this->hasGlobMetacharacters($name))
		{
			$this->error = Translations::translate('The image name contains invalid characters') . '.';

			return false;
		}

		if(!file_exists($this->liveFolder . $name) OR !unlink($this->liveFolder . $name))
		{
			$this->error .= Translations::translate('We could not delete the live image.') . ' ';
		}

		if(!file_exists($this->thumbsFolder . $name) OR !unlink($this->thumbsFolder . $name))
		{
			$this->error .= Translations::translate('We could not delete the thumb image.') . ' ';
		}

		# delete custom images (resized and grayscaled) array_map('unlink', glob("some/dir/*.txt"));
		$pathinfo = pathinfo($name);
		$pathinfo['extension'] = $pathinfo['extension'] ?? '';

		foreach(glob($this->originalFolder . $pathinfo['filename'] . '\.*') as $image)
		{
			# defense in depth: only delete files that actually carry the requested name
			if(pathinfo($image, PATHINFO_FILENAME) !== $pathinfo['filename'])
			{
				continue;
			}

			# you could check if extension is the same here
			if(!unlink($image))
			{
				$this->error = Translations::translate('We could not delete the original image in') . ' ' . $this->originalFolder;
			}
		}

		foreach(glob($this->customFolder . $pathinfo['filename'] . '\-*.' . $pathinfo['extension']) as $image)
		{
			# defense in depth: only delete files that actually carry the requested name
			if(strpos(basename($image), $pathinfo['filename'] . '-') !== 0)
			{
				continue;
			}

			# you could check if extension is the same here
			if(!unlink($image))
			{
				$this->error .= Translations::translate('we could not delete a custom image (grayscale or resized).') . ' ';
			}
		}
		
		if(!$this->error)
		{
			return true;
		}

		return false;
	}

	##################
	## 	  FILES 	##
	##################
 	
  	public function checkFileExists($filepath)
	{
		$pathinfo = pathinfo($filepath);
		if(!$pathinfo)
		{
			$this->error = Translations::translate('Could not read pathinfo');

			return false;
		}

		$filename = isset($pathinfo['extension']) ? $pathinfo['filename'] . '.' . $pathinfo['extension'] : $pathinfo['filename'];
		$newpath 	= false;

		if($this->checkFile('fileFolder', '', $filename))
		{
			$newpath = 'media/files/' . $filename;
		}

		return $newpath;
	}

	public function publishFile($name)
	{
		$pathinfo = pathinfo($name);
		if(!$pathinfo)
		{
			$this->error = Translations::translate('Could not read pathinfo');

			return false;
		}

		$filename = isset($pathinfo['extension']) ? $pathinfo['filename'] . '.' . $pathinfo['extension'] : $pathinfo['filename'];
		$filepath = $this->tmpFolder . $filename;


		if(!file_exists($this->tmpFolder . $filename))
		{
			$this->error = Translations::translate('We did not find the file in the tmp-folder or could not read it') . '.';
			return false;
		}

		$success = rename($this->tmpFolder . $filename, $this->fileFolder . $filename);
		
		if($success === true)
		{
			# return true;
			return 'media/files/' . $filename;
		}

		return false;
	}

	public function getFileList()
	{
		$filelist	= [];

		if(is_dir($this->fileFolder))
		{
			$files 		= scandir($this->fileFolder);

			foreach ($files as $key => $name)
			{
				if (!in_array($name, array(".","..","filerestrictions.yaml")) && file_exists($this->fileFolder . $name))
				{
					$filelist[] = [
						'name' 		=> $name,
						'timestamp'	=> filemtime($this->fileFolder . $name),
						'bytes' 	=> filesize($this->fileFolder . $name),					
						'info'		=> pathinfo($this->fileFolder . $name),
						'url'		=> 'media/files/' . $name,
					];
				}
			}

			$filelist = Helpers::array_sort($filelist, 'timestamp', SORT_DESC);
		}

		return $filelist;
	}

	public function deleteMediaFile($name)
	{
		# validate name 
		$name = basename($name);

		if($this->isReservedMediaName($name))
		{
			$this->error = Translations::translate('You do not have enough rights.');

			return false;
		}

		if(!file_exists($this->fileFolder . $name))
		{
			$this->error = Translations::translate('File not found.');

			return false;
		}

		if(unlink($this->fileFolder . $name))
		{
			return true;
		}

		$this->error = Translations::translate('We could not delete the file.');

		return false;
	}

	public function deleteFileWithName($name)
	{
		# e.g. delete $name = 'logo';

		$name = basename($name);

		if($name != '' && !in_array($name, array(".","..")) && !$this->isReservedMediaName($name) && strpbrk($name, '*?[]{}') === false)
		{
			foreach(glob($this->fileFolder . $name) as $file)
			{
				unlink($file);
			}
		}
	}

	/**
	 * Checks if a media filename is reserved and must never be deleted
	 * through the media file api: dotfiles, the file-restriction registry
	 * (filerestrictions.yaml) and yaml configuration files.
	 *
	 * @param string $name The filename to check.
	 * @return bool True if the name is reserved and must not be deleted.
	 */
	public function isReservedMediaName($name)
	{
		$extension = pathinfo($name, PATHINFO_EXTENSION);

		if(
			$name === ''
			|| $name === '.'
			|| $name === '..'
			|| str_starts_with($name, '.')
			|| strtolower($name) === 'filerestrictions.yaml'
			|| in_array(strtolower((string)$extension), array('yaml', 'yml'), true)
		)
		{
			return true;
		}

		return false;
	}

	##################
	## 	 POST PAGES	##
	##################

	public function transformPagesToPosts($folder)
	{
		$filetypes			= array('md', 'txt', 'yaml');
		$result 			= true;

		foreach($folder->folderContent as $page)
		{
			# create old filename without filetype
			$oldFile 	= $this->contentFolder . $page->pathWithoutType;

			# set default date
			$date 		= date('Y-m-d', time());
			$time		= date('H-i', time());

			$meta 		= $this->getYaml('contentFolder', '', $page->pathWithoutType . '.yaml');

			if($meta)
			{
				# get dates from meta
				if(isset($meta['meta']['manualdate'])){ $date = $meta['meta']['manualdate']; }
				elseif(isset($meta['meta']['created'])){ $date = $meta['meta']['created']; }
				elseif(isset($meta['meta']['modified'])){ $date = $meta['meta']['modified']; }

				# set time
				if(isset($meta['meta']['time']))
				{
					$time = $meta['meta']['time'];
				}
			}

			$datetime 	= $date . '-' . $time;
			$datetime 	= implode(explode('-', $datetime));
			$datetime	= substr($datetime,0,12);

			# create new file-name without filetype
			$newFile 	= $this->contentFolder . $folder->path . DIRECTORY_SEPARATOR . $datetime . '-' . $page->slug;

			foreach($filetypes as $filetype)
			{
				$oldFilePath = $oldFile . '.' . $filetype;
				$newFilePath = $newFile . '.' . $filetype;
							
				#check if file with filetype exists and rename
				if($oldFilePath != $newFilePath && file_exists($oldFilePath))
				{
					if(@rename($oldFilePath, $newFilePath))
					{
						$result = $result;
					}
					else
					{
						$this->error = "could not rename $oldFilePath to $newFilePath";
						$result = false;
					}
				}
			}
		}

		return $result;
	}

	public function transformPostsToPages($folder)
	{
		$filetypes			= array('md', 'txt', 'yaml');
		$index				= 0;
		$result 			= true;

		foreach($folder->folderContent as $page)
		{
			# create old filename without filetype
			$oldFile 	= $this->contentFolder . $page->pathWithoutType;

			$order 		= Slug::getOrderPrefix($index);

			# create new file-name without filetype
			$newFile 	= $this->contentFolder . $folder->path . DIRECTORY_SEPARATOR . $order . '-' . $page->slug;

			foreach($filetypes as $filetype)
			{
				$oldFilePath = $oldFile . '.' . $filetype;
				$newFilePath = $newFile . '.' . $filetype;
				
				#check if file with filetype exists and rename
				if($oldFilePath != $newFilePath && file_exists($oldFilePath))
				{
					if(@rename($oldFilePath, $newFilePath))
					{
						$result = $result;
					}
					else
					{
						$this->error = "could not rename $oldFilePath to $newFilePath";
						$result = false;
					}
				}
			}

			$index++;
		}

		return $result;
	}
}